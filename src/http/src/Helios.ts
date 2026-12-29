import type { IncomingMessage, ServerResponse } from 'node:http';
import http from 'node:http';
import { CONTROLLER_REQUEST } from '@heliosjs/core/constants';
import type {
  ControllerClass,
  ControllerMeta,
  ControllerType,
  IController,
  MiddlewareCB,
  MiddlewaresMetadataItem,
  NonEmptyArray,
  Request,
  Response,
} from '@heliosjs/core/types';
import {
  assertValidCORSConfig,
  handleCORS,
  Logger,
  reflectControllerMeta,
  SSEServer,
  SSEService,
  sanitizeRequest,
  setFingerprintConfig,
  setRolesExtractor,
  WebSocketServer,
  WebSocketService,
} from '@heliosjs/core/utils';
import type { Plugin as HttpPlugin, IHttpServer, ServerConfig } from './types/http';
import {
  Plugin,
  RequestFactory,
  ResponseFactory,
  resolveConfig,
  staticMiddleware,
} from './utils/http';

function matchesConfiguredPath(value: string | undefined, configuredPath: string): boolean {
  if (!value) return false;
  try {
    const pathname = new URL(value, 'http://localhost').pathname;
    const normalized =
      configuredPath.length > 1 && configuredPath.endsWith('/')
        ? configuredPath.slice(0, -1)
        : configuredPath;
    return pathname === normalized || pathname.startsWith(`${normalized}/`);
  } catch {
    return false;
  }
}

/**
 * HTTP runtime entrypoint for Helios applications.
 *
 * It compiles decorated controllers, wires middleware/plugins, and exposes
 * lifecycle methods to start/stop the underlying Node.js HTTP server.
 *
 * @example
 * const app = new Helios(AppModule);
 * await app.listen(3000, '0.0.0.0');
 */
export class Helios extends Plugin implements IHttpServer {
  private readonly config: ServerConfig;
  private readonly logger: Logger;
  private isRunning = false;
  private listenPromise?: Promise<http.Server>;
  /** Bound once so `process.on`/`removeListener` target the same reference. */
  private readonly handleShutdownSignal = () => {
    void this.close();
  };
  private readonly sse?: SSEServer;
  private websocket?: WebSocketServer;
  controllers: ControllerType[] = [];
  middlewares: MiddlewareCB[] = [];
  globalMiddlewares: MiddlewareCB[] = [];
  app: http.Server;
  plugins: HttpPlugin[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  staticMiddlewares: ((...args: any[]) => any)[] = [];
  rootControllers: ControllerType[] = [];

  /**
   * Creates a new Helios HTTP application.
   *
   * @param configOrClass - Root module/class that contains server decorators
   * and controller configuration.
   */
  constructor(configOrClass: new (...args: unknown[]) => unknown) {
    super();
    this.config = resolveConfig(configOrClass);
    if (this.config.cors) assertValidCORSConfig(this.config.cors);

    this.logger = new Logger({
      ...this.config.log,
      prefix: this.config.log === false ? 'Helios' : this.config.log?.prefix ?? 'Helios',
    });
    if (this.config.log === false) {
      this.logger.setLevel('silent');
    }

    if (this.config.rbac?.getRoles) {
      setRolesExtractor(this.config.rbac.getRoles);
    }
    if (this.config.fingerprint) {
      setFingerprintConfig(this.config.fingerprint);
    }

    this.middlewares = this.middlewares.concat(this.config.middlewares ?? []);
    this.rootControllers = this.compileControllers(this.config.controllers ?? []);
    this.controllers = this.collectControllers(this.config.controllers ?? []);

    this.app = http.createServer(this.requestHandler.bind(this));

    if (this.config.requestTimeout !== undefined) {
      this.app.requestTimeout = this.config.requestTimeout;
    }
    if (this.config.headersTimeout !== undefined) {
      this.app.headersTimeout = this.config.headersTimeout;
    }

    for (const st of this.config.statics ?? []) {
      const staticMw = staticMiddleware(st.root ?? st.path, {
        ...st.options,
        path: st.root ? st.path : undefined,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
      this.staticMiddlewares.push(staticMw);
    }

    if (this.config.websocket && this.config.graphql) {
      throw new Error(`You  can't use custom websocket with graphql`);
    }
    if (this.config.websocket) {
      this.setUpWebsocket();
    }

    if (this.config.sse?.enabled) {
      this.sse = new SSEServer(this.config.sse);
      if (this.config.cors) {
        this.sse.setCorsConfig(this.config.cors);
      }
      this.sse.registerControllers(this.controllers);
      SSEService.getInstance().initialize(this.sse);
    }

    this.logConfig();
  }

  /**
   * Initializes the built-in WebSocket server using current HTTP server and config.
   *
   * This method is called automatically when `websocket` config is enabled.
   */
  setUpWebsocket() {
    const { controllers: _controllers, lazy: _lazy, ...websocketOptions } =
      this.config.websocket ?? { path: '/ws', controllers: [] };
    // Explicit `websocket.allowedOrigins` wins; otherwise reuse the global CORS
    // policy. Without either, WebSocketServer falls back to same-origin only.
    if (websocketOptions.allowedOrigins === undefined) {
      const origins = this.websocketOrigins();
      if (origins) {
        websocketOptions.allowedOrigins = origins;
      }
    }
    this.websocket = new WebSocketServer(this.app, websocketOptions);
    const wsMeta: ControllerMeta = {
      prefix: '/',
      routes: [],
      name: 'ws-entry',
      controllers: [],
      functions: [],
    };
    this.websocket.registerControllers(
      (this.config.websocket?.controllers ?? []).map((C) => new C(wsMeta))
    );
    WebSocketService.getInstance().initialize(this.websocket);
  }

  private logConfig() {
    this.logger.log('Server Configuration');
    this.logger.log(`  Host: ${this.config.host ?? 'localhost'}`);
    this.logger.log(`  Port: ${this.config.port ?? 3000}`);
    this.logger.log(`  Websocket: ${!!this.config.websocket}`);
    this.logger.log(`  Websocket path prefix: ${this.config.websocket?.path ?? '/ws'}`);
    this.logger.log(`  Global Middlewares: ${this.middlewares?.length || 0}`);
    this.logger.log(`  Error handler: ${!this.config.errorHandler}`);
    this.logger.log(`  Global Interceptors: ${!!this.config.interceptors?.length}`);
    this.logger.log(`  Controllers: ${this.controllers?.length ?? 0}`);
    this.logger.log(
      `  Sub controllers: ${this.controllers.length - (this.config.controllers?.length ?? 0)}`
    );
    this.logger.log(`  GraphQL resolvers: ${this.config.graphql?.resolvers?.length ?? 0}`);
  }

  /**
   * Starts the HTTP server.
   *
   * If no arguments are provided, values are resolved from server config and
   * then fallback to `3000` and `localhost`.
   *
   * @param port - Optional TCP port.
   * @param host - Optional hostname or IP to bind.
   * @returns Promise resolving with the underlying Node.js server instance.
   *
   * @example
   * await app.listen();
   * await app.listen(8080, '127.0.0.1');
   */
  public async listen(port?: number, host?: string) {
    if (this.isRunning) {
      return this.app;
    }

    const listenPort = port ?? this.config.port ?? 3000;
    const listenHost = host ?? this.config.host ?? 'localhost';

    if (this.config.graphql) {
      await this.setupGraphQL();
    }

    this.isRunning = true;
    // SIGTERM/SIGINT -> stop accepting connections and drain in-flight
    // requests via the existing close(); removed again in close() so
    // repeated listen()/close() cycles (tests) don't accumulate listeners.
    process.once('SIGTERM', this.handleShutdownSignal);
    process.once('SIGINT', this.handleShutdownSignal);
    this.listenPromise = new Promise<http.Server>((resolve, reject) => {
      const server = this.app.listen(listenPort, listenHost, async () => {
        this.logger.log(`Server started successfully! http://${listenHost}:${listenPort}`);
        await this.callPluginMethod('onStart', this.app);
        resolve(server);
      });
      server.on('error', (err) => {
        this.isRunning = false;
        process.removeListener('SIGTERM', this.handleShutdownSignal);
        process.removeListener('SIGINT', this.handleShutdownSignal);
        reject(err);
      });
    });
    return this.listenPromise;
  }

  /**
   * Gracefully stops the HTTP server.
   *
   * Executes plugin `onStop` hooks and resolves when all open connections are
   * closed. If the server is already stopped, it resolves immediately.
   *
   * @returns Promise that resolves once shutdown is complete.
   */
  public async close(): Promise<void> {
    process.removeListener('SIGTERM', this.handleShutdownSignal);
    process.removeListener('SIGINT', this.handleShutdownSignal);
    return new Promise((resolve, reject) => {
      if (!this.isRunning) {
        resolve();
        return;
      }

      const doClose = () => {
        this.app.close(async (err) => {
          if (err) {
            reject(err);
            return;
          }
          await this.callPluginMethod('onStop', this.app);
          this.isRunning = false;
          resolve();
        });
      };

      if (this.listenPromise) {
        this.listenPromise.then(doClose).catch(() => doClose());
      } else {
        doClose();
      }
    });
  }

  /**
   * Returns runtime status and effective server configuration.
   *
   * @returns Current running flag and resolved server config.
   */
  public status() {
    return { running: this.isRunning, config: this.config };
  }

  private async requestHandler(req: IncomingMessage, res: ServerResponse) {
    let request: Request;
    try {
      const graphqlPath = this.config.graphql?.path ?? '/graphql';
      const isGraphQLRequest =
        !!this.config.graphql && matchesConfiguredPath(req.url, graphqlPath);
      request = await RequestFactory.create(
        req,
        this.config.bodyLimit,
        this.config.trustProxy,
        isGraphQLRequest,
        this.config.canonicalHost,
      );
    } catch (error) {
      // Body too large / malformed JSON / bad URL — reply before we have a Request.
      const status = (error as { status?: number })?.status ?? 400;
      const code = (error as { code?: string })?.code ?? 'BAD_REQUEST';
      const message = (error as Error)?.message ?? 'Bad Request';
      if (!res.headersSent) {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        // The request body may be unread/oversized at this point; don't reuse
        // this socket for a pipelined request.
        res.setHeader('Connection', 'close');
        res.end(JSON.stringify({ code, status, message }));
      }
      return;
    }
    const response = ResponseFactory.create(res, request);
    // Apply defaults up front so direct `res.json()` / `res.send()` / static /
    // SSE writes carry the same hardening as framework-finalized responses.
    this.applyDefaultSecurityHeaders(request, response);
    let sseHandled = false;

    // PluginDispatch logs and swallows hook failures itself.
    await this.callPluginHook('beforeRequest', req);
    if (response.headersSent) return;

    try {
      const handledCors = this.config.cors
        ? handleCORS(request, response, this.config.cors)
        : { permitted: true, continue: true };

      if (!handledCors.permitted) {
        response.status = 403;
        response.data = 'CORS: Origin not allowed';
        return this.sendResponse(request, response);
      }
      if (!handledCors.continue && handledCors.permitted) {
        return this.sendResponse(request, response);
      }

      await this.beforeRequest(request, response, async () => {
        if (response.headersSent) return;
        await this.callPluginHook('beforeRoute', request, response);
        if (response.headersSent) return;

        const ssePath = this.config.sse?.path ?? '/events';
        const normalizedSsePath =
          ssePath.length > 1 && ssePath.endsWith('/') ? ssePath.slice(0, -1) : ssePath;
        if (this.sse && request.method === 'GET' && request.path === normalizedSsePath) {
          sseHandled = true;
          const origin = request.getHeader('origin');
          const originValue = Array.isArray(origin) ? origin[0] : origin;
          await this.sse.createConnection(
            response.raw as unknown as ServerResponse,
            originValue,
          );
          return;
        }

        await this.runController(request, response);
      });

      if (sseHandled) return this.sendResponse(request, response);
      return this.sendResponse(request, response);
    } catch (error: unknown) {
      response.error(error);
      return this.sendResponse(request, response);
    }
  }

  private async beforeRequest(
    request: Request,
    response: Response,
    restOfPipeline?: () => Promise<void>
  ) {
    for (const sanitizer of this.config.sanitizers ?? []) {
      sanitizeRequest(request, sanitizer);
    }

    // Fast path: no static/config/global middleware registered at all (the
    // common case for a route with none declared). Skip building the nested
    // runMiddlewares/afterStatic/afterConfig closures below — each request
    // would otherwise allocate them and pay ~6 extra async hops just to find
    // every stage empty.
    if (
      this.staticMiddlewares.length === 0 &&
      this.middlewares.length === 0 &&
      this.globalMiddlewares.length === 0
    ) {
      if (restOfPipeline) await restOfPipeline();
      return;
    }

    const runMiddlewares = async (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      middlewares: ((...args: any[]) => any)[],
      index: number,
      rest: () => Promise<void>
    ): Promise<void> => {
      if (index >= middlewares.length) {
        return rest();
      }
      const middleware = middlewares[index];
      const nextFn = async (error?: Error) => {
        if (error) throw error;
        return runMiddlewares(middlewares, index + 1, rest);
      };
      await middleware(request, response, nextFn);
    };

    const afterStatic: () => Promise<void> = async () => {
      const afterConfig: () => Promise<void> = async () => {
        await runMiddlewares(this.globalMiddlewares, 0, async () => {
          if (restOfPipeline) {
            await restOfPipeline();
          }
        });
      };
      await runMiddlewares(this.middlewares, 0, afterConfig);
    };

    await runMiddlewares(this.staticMiddlewares, 0, async () => {
      if (response.raw.headersSent) {
        return;
      }
      await afterStatic();
    });
  }
  private collectControllers(controllers: ControllerType[] = []): ControllerType[] {
    const result: ControllerType[] = [];
    for (const ControllerClass of controllers) {
      if (typeof ControllerClass !== 'function') {
        continue;
      }
      if (!result.includes(ControllerClass)) {
        result.push(ControllerClass);
      }
      // `@Controller`'s decorator stores nested `controllers` under
      // DECORATOR.controller via defineControllerMeta — read it the same way
      // core does, not a standalone metadata key nothing writes to.
      const subControllers = reflectControllerMeta(ControllerClass.prototype).controllers ?? [];

      if (subControllers.length > 0) {
        const nestedControllers = this.collectControllers(subControllers);
        for (const nested of nestedControllers) {
          if (!result.includes(nested)) {
            result.push(nested);
          }
        }
      }
    }

    return result;
  }
  private async runController(request: Request, response: Response) {
    for (const instance of this.rootControllers ?? []) {
      const controller = instance as unknown as IController;
      if (typeof controller[CONTROLLER_REQUEST] === 'function') {
        const done = await controller[CONTROLLER_REQUEST](request, response);
        if (done) {
          break;
        }
      }
    }
  }
  private compileControllers(appControllers: ControllerClass[]) {
    const prefix = '/';

    const functions: MiddlewaresMetadataItem[] = this.middlewares.map((middleware) => ({
      middleware,
    }));

    if (this.config.errorHandler) {
      functions.unshift({ errorHandler: this.config.errorHandler });
    }

    const meta: ControllerMeta = {
      prefix,
      routes: [],
      name: 'server-entry',
      controllers: [],
      functions: functions.filter(Boolean),
    };

    const controllers: ControllerType[] = [];

    for (const ControllerClass of appControllers ?? []) {
      controllers.push(new ControllerClass(meta));
    }

    return controllers;
  }

  private async sendResponse(request: Request, response: Response): Promise<void> {
    if (response.headersSent) return;

    const currentContentType = response.getHeader('Content-Type');
    if (!currentContentType || currentContentType === 'application/json') {
      // Res's constructor already defaults Content-Type to application/json,
      // so the common (non-string-body) case would otherwise call
      // setHeader() a second time with the exact same value — a wasted round
      // trip through Node's header-name/value validation. Only set when it's
      // actually changing.
      const contentType = typeof response.data === 'string' ? 'text/plain' : 'application/json';
      if (currentContentType !== contentType) {
        response.setHeader('Content-Type', contentType);
      }
    }

    try {
      this.applyDefaultSecurityHeaders(request, response);
      // `X-Response-Time` is set inside response.end(). HEAD carries the same
      // headers as GET but no body.
      response.end(request.method === 'HEAD' ? undefined : response.data);
    } catch {
      // `response.end()` marks its own `_headersSent` true before attempting
      // the write (so a concurrent call short-circuits), so by the time it
      // throws `response.headersSent` is already true — check the raw
      // transport's own flag instead to see whether bytes actually went out.
      if (!response.raw?.headersSent) {
        response.status = 500;
      }
      return;
    }
    // PluginDispatch logs and swallows hook failures itself.
    await this.callPluginHook('afterResponse', request, response);
  }

  private async setupGraphQL() {
    if (!this.config.graphql?.resolvers?.length) return;
    const [{ createYoga, createPubSub }, { buildSchema }, { useServer }] = await Promise.all([
      import('graphql-yoga'),
      import('type-graphql'),
      import('graphql-ws/use/ws'),
    ]);

    const graphqlWsServer = new WebSocketServer(this.app, {
      path: this.config.graphql.path ?? '/graphql',
      allowedOrigins: this.websocketOrigins(),
    });

    const schemaConfig = {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      resolvers: this.config.graphql?.resolvers as NonEmptyArray<Function>,
      validate: true,
    };

    if (this.config.graphql.pubSub) {
      Object.assign(schemaConfig, { pubSub: this.config.graphql.pubSub });
    }

    const schema = await buildSchema(schemaConfig);

    const yoga = createYoga({
      schema,
      context: (ctx) => {
        return {
          request: ctx.request,
          headers: ctx.request?.headers,
          pubSub: this.config.graphql?.pubSub ?? createPubSub(),
        };
      },
      graphiql: !!this.config.graphql?.playground,
    });

    if (this.config.graphql.pubSub) {
      useServer(
        { schema, context: () => ({ pubSub: this.config.graphql?.pubSub }) },
        graphqlWsServer.wss
      );
    }
    this.use(async (req, res, next) => {
      if (!matchesConfiguredPath(req.requestUrl.pathname, this.config.graphql?.path ?? '/graphql')) {
        return next();
      }
      this.applyDefaultSecurityHeaders(req, res);
      await yoga(req.raw, res.raw);
    });
  }

  private websocketOrigins(): string[] | ((origin: string) => boolean) | undefined {
    const origin = this.config.cors?.origin;
    if (!origin) return undefined;
    if (origin === '*') return () => true;
    if (typeof origin === 'string') return [origin];
    if (Array.isArray(origin)) return origin;
    return origin;
  }

  private applyDefaultSecurityHeaders(request: Request, response: Response): void {
    if (typeof response.setHeader !== 'function') {
      return;
    }

    const hasHeader = (name: string): boolean => {
      if (typeof response.hasHeader === 'function') {
        return response.hasHeader(name);
      }
      return typeof response.getHeader === 'function' && response.getHeader(name) !== undefined;
    };

    if (!hasHeader('X-Content-Type-Options')) {
      response.setHeader('X-Content-Type-Options', 'nosniff');
    }
    if (!hasHeader('X-Frame-Options')) {
      response.setHeader('X-Frame-Options', 'DENY');
    }
    if (!hasHeader('Referrer-Policy')) {
      response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
    if (request.isSecure() && !hasHeader('Strict-Transport-Security')) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  }

  /**
   * Registers a global middleware at runtime.
   *
   * Middleware added via this method runs before route dispatch for every request.
   *
   * @param middleware - Middleware callback to prepend to global middleware chain.
   * @returns Current Helios instance for chaining.
   *
   * @example
   * app.use(async (req, res, next) => {
   *   req.headers['x-request-source'] = 'runtime';
   *   await next();
   * });
   */
  public use(middleware: MiddlewareCB): this {
    this.globalMiddlewares.push(middleware);
    return this;
  }
}
