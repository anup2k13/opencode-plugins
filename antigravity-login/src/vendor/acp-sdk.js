// @bun
// @agentclientprotocol/sdk 2.15.0 (Apache-2.0, see acp-sdk.LICENSE), bundled by scripts/vendor-acp.ts.
// MessageChannel is compiled out so nextTask() uses setImmediate on Bun:
// https://github.com/anup2k13/opencode-plugins/issues/3. Generated file; don't edit it by hand.

// node_modules/@agentclientprotocol/sdk/dist/core/jsonrpc.js
var CANCEL_REQUEST_METHOD = "$/cancel_request";
function treatSessionNotFoundAsSuccess(method, response, success) {
  if (method !== "session/close" && method !== "session/delete") {
    return response;
  }
  return response.catch((error) => {
    if (error instanceof RequestError && error.code === -32002) {
      return success();
    }
    throw error;
  });
}
function isRequestMessage(value) {
  return isJsonRpcEnvelope(value) && "id" in value && typeof value["method"] === "string" && isJsonRpcId(value["id"]);
}
function isResponseMessage(value) {
  if (!isJsonRpcEnvelope(value) || "method" in value) {
    return false;
  }
  if (!("id" in value) || !isJsonRpcId(value["id"])) {
    return false;
  }
  const hasResult = Object.hasOwn(value, "result");
  const hasError = Object.hasOwn(value, "error");
  if (hasResult === hasError) {
    return false;
  }
  return !hasError || isErrorResponse(value["error"]);
}
function isNotificationMessage(value) {
  return isJsonRpcEnvelope(value) && !("id" in value) && typeof value["method"] === "string";
}
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function isJsonRpcEnvelope(value) {
  return isRecord(value) && value["jsonrpc"] === "2.0";
}
function isJsonRpcId(value) {
  return value === null || typeof value === "string" || typeof value === "number" && Number.isFinite(value);
}
function isResponseShapedMessage(value) {
  return isRecord(value) && !("method" in value) && (("id" in value) || ("result" in value) || ("error" in value));
}
function cancelRequestId(params) {
  if (!isRecord(params) || !isJsonRpcId(params["requestId"])) {
    return;
  }
  return params["requestId"];
}
function isErrorResponse(value) {
  return isRecord(value) && typeof value["code"] === "number" && Number.isInteger(value["code"]) && typeof value["message"] === "string";
}
var Handled = {
  yes() {
    return { handled: true };
  },
  no(message, retry = false) {
    return { handled: false, message, retry };
  }
};
var taskChannel;
var tasksAwaited = [];
function openTaskChannel() {
  const { port1: receiver, port2: sender } = new undefined;
  const channel = { sender, receiver };
  receiver.onmessage = () => {
    tasksAwaited.shift()?.();
    if (tasksAwaited.length > 0) {
      return;
    }
    if (channel.receiver.unref) {
      channel.receiver.unref();
    } else {
      channel.receiver.close();
      taskChannel = undefined;
    }
  };
  return channel;
}
function nextTask() {
  return new Promise((resolve) => {
    if (true) {
      if (typeof setImmediate === "function") {
        setImmediate(resolve);
      } else {
        setTimeout(resolve, 0);
      }
      return;
    }
    taskChannel ??= openTaskChannel();
    if (tasksAwaited.push(resolve) === 1) {
      taskChannel.receiver.ref?.();
    }
    taskChannel.sender.postMessage(undefined);
  });
}
function rejectedPromise(error) {
  const promise = Promise.reject(error);
  promise.catch(() => {});
  return promise;
}
function errorDetails(error) {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "object" && error != null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return;
}
function isZodError(error) {
  return typeof error === "object" && error !== null && "name" in error && error.name === "ZodError" && "issues" in error && Array.isArray(error.issues) && "format" in error && typeof error.format === "function";
}
function describeInvalidMessage(message) {
  if (Array.isArray(message)) {
    return { type: "array" };
  }
  if (isRecord(message)) {
    return { type: "object", keys: Object.keys(message) };
  }
  return { type: message === null ? "null" : typeof message };
}
function errorToResult(error) {
  if (error instanceof RequestError) {
    return error.toResult();
  }
  if (isZodError(error)) {
    return RequestError.invalidParams(error.format()).toResult();
  }
  const details = errorDetails(error);
  try {
    return RequestError.internalError(details ? JSON.parse(details) : {}).toResult();
  } catch {
    return RequestError.internalError({ details }).toResult();
  }
}
function requestCancelledError(reason) {
  if (reason instanceof RequestError && reason.code === -32800) {
    return reason;
  }
  return RequestError.requestCancelled(reason);
}
function errorToRequestResult(error, signal) {
  const requestCancelled = abortErrorToRequestCancelled(error, signal);
  return requestCancelled ? requestCancelled.toResult() : errorToResult(error);
}
function abortErrorToRequestCancelled(error, signal) {
  if (!signal.aborted || !isAbortError(error)) {
    return;
  }
  return requestCancelledError(signal.reason);
}
function isAbortError(error) {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const maybeAbortError = error;
  return maybeAbortError.name === "AbortError" || maybeAbortError.code === "ABORT_ERR";
}

class RequestResponder {
  id;
  sendResult;
  signal;
  finishRequest;
  didRespond = false;
  constructor(id, sendResult, signal = new AbortController().signal, finishRequest) {
    this.id = id;
    this.sendResult = sendResult;
    this.signal = signal;
    this.finishRequest = finishRequest;
  }
  get responded() {
    return this.didRespond;
  }
  respond(response) {
    return this.respondWithResult({ result: response ?? null });
  }
  respondWithError(error) {
    const errorResponse = error instanceof RequestError ? error.toErrorResponse() : error;
    return this.respondWithResult({ error: errorResponse });
  }
  respondWithResult(result) {
    if (this.didRespond) {
      return rejectedPromise(new Error("JSON-RPC request already responded"));
    }
    this.didRespond = true;
    return this.sendResult(result).finally(() => {
      this.finishRequest?.();
    });
  }
}
var nullIdResponders = new WeakSet;
class HandlerRegistration {
  disposeHandler;
  active = true;
  constructor(disposeHandler) {
    this.disposeHandler = disposeHandler;
  }
  dispose() {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.disposeHandler();
  }
  [Symbol.dispose]() {
    this.dispose();
  }
  runIndefinitely() {
    return this;
  }
}

class ConnectionContext {
  connection;
  constructor(connection) {
    this.connection = connection;
  }
  sendRequest(method, params, mapResponse, options) {
    return this.connection.sendRequest(method, params, mapResponse, options);
  }
  sendNotification(method, params) {
    return this.connection.sendNotification(method, params);
  }
  sendCancelRequest(requestId) {
    return this.connection.sendCancelRequest(requestId);
  }
  addDynamicHandler(handler) {
    return this.connection.addDynamicHandler(handler);
  }
  get signal() {
    return this.connection.signal;
  }
  get closed() {
    return this.connection.closed;
  }
}

class Connection {
  pendingResponses = new Map;
  incomingRequests = new Map;
  nextRequestId = 0;
  staticHandlers = [];
  dynamicHandlers = new Set;
  fallbackHandlers = [];
  stream;
  writeQueue = Promise.resolve();
  abortController = new AbortController;
  closedPromise;
  retryQueue = [];
  context = new ConnectionContext(this);
  receiveReader;
  closedLocally = false;
  constructor(requestHandlerOrStream, notificationHandlerOrHandlers, streamOrOptions, options) {
    if (typeof requestHandlerOrStream === "function") {
      const requestHandler = requestHandlerOrStream;
      const notificationHandler = notificationHandlerOrHandlers;
      const stream = streamOrOptions;
      this.initialize(stream, [
        ...options?.handlers ?? [],
        this.legacyHandler(requestHandler, notificationHandler)
      ], options);
      return;
    }
    const stream = requestHandlerOrStream;
    const handlers = notificationHandlerOrHandlers;
    const connectionOptions = streamOrOptions;
    this.initialize(stream, [...connectionOptions?.handlers ?? [], ...handlers], connectionOptions);
  }
  static builder() {
    return new ConnectionBuilder;
  }
  runUntil(op) {
    let opSettled = false;
    const opPromise = Promise.resolve().then(() => op(this.context)).finally(() => {
      opSettled = true;
    });
    const closedPromise = this.closed.then(() => {
      if (opSettled) {
        return new Promise(() => {});
      }
      throw this.closedReason();
    });
    return Promise.race([opPromise, closedPromise]).finally(() => {
      opSettled = true;
      this.close();
    });
  }
  addDynamicHandler(handler) {
    this.dynamicHandlers.add(handler);
    if (this.retryQueue.length > 0) {
      for (const message of this.retryQueue.splice(0)) {
        this.processIncomingMessage(message).catch((error) => this.shutdown(error));
      }
    }
    return new HandlerRegistration(() => {
      this.dynamicHandlers.delete(handler);
    });
  }
  get signal() {
    return this.abortController.signal;
  }
  get closed() {
    return this.closedPromise;
  }
  getContext() {
    return this.context;
  }
  sendRequest(method, params, mapResponse, options = {}) {
    if (this.abortController.signal.aborted) {
      return rejectedPromise(this.closedReason());
    }
    const request = this.prepareRequest(method, params, mapResponse, options);
    const requestSent = this.sendMessage(request.message);
    requestSent.catch(() => {});
    if (options.cancellationSignal?.aborted) {
      request.cancel();
    }
    return request.response;
  }
  sendCancelRequest(requestId) {
    return this.sendNotification(CANCEL_REQUEST_METHOD, { requestId });
  }
  sendNotification(method, params) {
    if (this.abortController.signal.aborted) {
      return rejectedPromise(this.closedReason());
    }
    return this.sendMessage({ jsonrpc: "2.0", method, params });
  }
  prepareRequest(method, params, mapResponse, options = {}) {
    const id = this.nextRequestId++;
    let cancel = () => {};
    const response = new Promise((resolve, reject) => {
      const pendingResponse = {
        resolve: (value) => {
          try {
            resolve(mapResponse ? mapResponse(value) : value);
          } catch (error) {
            reject(error);
          }
        },
        reject
      };
      cancel = () => {
        if (pendingResponse.cancellationSent) {
          return;
        }
        pendingResponse.cancellationSent = true;
        pendingResponse.cleanup?.();
        this.sendCancelRequest(id).catch(() => {});
        if (options.stopWaitingOnCancel) {
          pendingResponse.abandoned = true;
          reject(requestCancelledError(options.cancellationSignal?.reason));
        }
      };
      options.cancellationSignal?.addEventListener("abort", cancel, {
        once: true
      });
      pendingResponse.cleanup = () => {
        options.cancellationSignal?.removeEventListener("abort", cancel);
      };
      this.pendingResponses.set(id, pendingResponse);
    });
    response.catch(() => {});
    return {
      message: { jsonrpc: "2.0", id, method, params },
      response,
      cancel: () => cancel()
    };
  }
  close(error) {
    if (this.abortController.signal.aborted) {
      return;
    }
    this.closedLocally = true;
    this.shutdown(error);
  }
  closeFromPeer(error) {
    this.shutdown(error);
  }
  shutdown(error) {
    if (this.abortController.signal.aborted) {
      return;
    }
    const closeError = error ?? new Error("ACP connection closed");
    this.abortController.abort(closeError);
    for (const pendingResponse of this.pendingResponses.values()) {
      pendingResponse.cleanup?.();
      pendingResponse.reject(closeError);
    }
    this.pendingResponses.clear();
    for (const controller of this.incomingRequests.values()) {
      controller.abort(closeError);
    }
    this.incomingRequests.clear();
    this.receiveReader?.cancel(closeError).catch(() => {});
  }
  initialize(stream, handlers, options) {
    this.stream = stream;
    this.staticHandlers = handlers;
    this.fallbackHandlers = [...options?.fallbackHandlers ?? []];
    this.closedPromise = new Promise((resolve) => {
      this.abortController.signal.addEventListener("abort", () => resolve());
    });
    nextTask();
    this.receive();
  }
  legacyHandler(requestHandler, notificationHandler) {
    return {
      handleMessage: async (message, cx) => {
        if (message.kind === "request") {
          const result = await requestHandler(message.method, message.params, cx);
          await message.responder.respond(result);
        } else {
          await notificationHandler(message.method, message.params, cx);
        }
        return Handled.yes();
      }
    };
  }
  async receive() {
    let closeError = undefined;
    try {
      const reader = this.stream.readable.getReader();
      this.receiveReader = reader;
      try {
        while (!this.abortController.signal.aborted) {
          const { value: message, done } = await reader.read();
          if (this.abortController.signal.aborted) {
            break;
          }
          if (done) {
            break;
          }
          this.receiveUnvalidatedMessage(message);
          await nextTask();
        }
      } finally {
        if (this.receiveReader === reader) {
          this.receiveReader = undefined;
        }
        reader.releaseLock();
      }
    } catch (error) {
      closeError = error;
    } finally {
      this.shutdown(closeError);
    }
  }
  receiveUnvalidatedMessage(message) {
    if (Array.isArray(message)) {
      this.sendMessage(protocolErrorResponse(RequestError.invalidRequest(undefined, "JSON-RPC batches are not supported"))).catch(() => {});
      return;
    }
    if (!isRequestMessage(message) && !isNotificationMessage(message) && !isResponseShapedMessage(message)) {
      this.sendMessage(protocolErrorResponse(RequestError.invalidRequest(message))).catch(() => {});
      return;
    }
    this.receiveMessage(message);
  }
  receiveMessage(message) {
    if (this.abortController.signal.aborted) {
      return Promise.resolve();
    }
    if (!isRecord(message)) {
      console.error("Invalid message", describeInvalidMessage(message));
      return Promise.resolve();
    }
    if ("method" in message) {
      if (!("id" in message)) {
        this.handleProtocolNotification(message);
      }
      return this.processIncomingMessage(this.toIncomingMessage(message)).catch((error) => this.shutdown(error));
    } else if ("id" in message) {
      this.handleResponse(message);
    } else {
      console.error("Invalid message", describeInvalidMessage(message));
    }
    return Promise.resolve();
  }
  dispatchStopped(message) {
    return this.abortController.signal.aborted && (this.closedLocally || message.kind === "request");
  }
  async processIncomingMessage(message) {
    if (this.dispatchStopped(message)) {
      return;
    }
    let current = message;
    let retry = false;
    try {
      for (const handler of [
        ...this.staticHandlers,
        ...this.dynamicHandlers.values(),
        ...this.fallbackHandlers
      ]) {
        if (this.dispatchStopped(current)) {
          return;
        }
        const result = await handler.handleMessage(current, this.context) ?? {
          handled: true
        };
        if (result.handled) {
          return;
        }
        current = result.message ?? current;
        retry = retry || Boolean(result.retry);
      }
      if (retry) {
        this.retryQueue.push(current);
      } else if (current.kind === "request") {
        await current.responder.respondWithError(RequestError.methodNotFound(current.method));
      }
    } catch (error) {
      if (this.dispatchStopped(current)) {
        return;
      }
      if (current.kind === "request" && !current.responder.responded) {
        await current.responder.respondWithResult(errorToRequestResult(error, current.responder.signal));
      } else {
        const response = errorToResult(error);
        if ("error" in response) {
          console.error("Error handling notification", {
            method: message.method,
            code: response.error.code,
            message: response.error.message
          });
        }
      }
    }
  }
  toIncomingMessage(message) {
    if ("id" in message) {
      const abortController = new AbortController;
      this.incomingRequests.set(message.id, abortController);
      const finishRequest = () => {
        if (this.incomingRequests.get(message.id) === abortController) {
          this.incomingRequests.delete(message.id);
        }
      };
      const responder = new RequestResponder(message.id, (result) => {
        const response = {
          jsonrpc: "2.0",
          id: nullIdResponders.has(responder) ? null : message.id,
          ...result
        };
        return this.sendMessage(response);
      }, abortController.signal, finishRequest);
      return {
        kind: "request",
        method: message.method,
        params: message.params,
        raw: message,
        signal: abortController.signal,
        responder
      };
    }
    return {
      kind: "notification",
      method: message.method,
      params: message.params,
      raw: message
    };
  }
  handleResponse(response) {
    const pendingResponse = this.pendingResponses.get(response.id);
    if (pendingResponse) {
      this.pendingResponses.delete(response.id);
      pendingResponse.cleanup?.();
      if (pendingResponse.abandoned) {
        return;
      }
      if (!isResponseMessage(response)) {
        pendingResponse.reject(RequestError.invalidRequest(response));
      } else if ("result" in response) {
        pendingResponse.resolve(response.result);
      } else {
        const { code, message, data } = response.error;
        pendingResponse.reject(new RequestError(code, message, data));
      }
    } else {
      console.error("Got response to unknown request", response.id);
    }
  }
  handleProtocolNotification(message) {
    if (message.method !== CANCEL_REQUEST_METHOD) {
      return;
    }
    const requestId = cancelRequestId(message.params);
    if (requestId === undefined) {
      return;
    }
    const controller = this.incomingRequests.get(requestId);
    if (!controller || controller.signal.aborted) {
      return;
    }
    controller.abort(RequestError.requestCancelled({ requestId }));
  }
  closedReason() {
    return this.abortController.signal.reason ?? new Error("ACP connection closed");
  }
  async sendMessage(message) {
    if (this.abortController.signal.aborted) {
      return rejectedPromise(this.closedReason());
    }
    this.writeQueue = this.writeQueue.then(async () => {
      if (this.abortController.signal.aborted) {
        throw this.closedReason();
      }
      const writer = this.stream.writable.getWriter();
      try {
        await writer.write(message);
      } finally {
        writer.releaseLock();
      }
    }).catch((error) => {
      this.shutdown(error);
      throw error;
    });
    return this.writeQueue;
  }
}

class ConnectionBuilder {
  handlers = [];
  fallbackHandlers = [];
  connectionName;
  name(name) {
    this.connectionName = name;
    return this;
  }
  withHandler(handler) {
    this.handlers.push(handler);
    return this;
  }
  withFallbackHandler(handler) {
    this.fallbackHandlers.push(handler);
    return this;
  }
  onReceiveMessage(handler) {
    return this.withHandler({
      handleMessage: async (message, cx) => await handler(message, cx) ?? Handled.no(message),
      describe: () => this.connectionName ?? "onReceiveMessage"
    });
  }
  onReceiveRequest(method, parse, handler) {
    return this.withHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "request" || message.method !== method) {
          return Handled.no(message);
        }
        const request = parse(message.params);
        return await handler(request, message.responder, cx) ?? Handled.yes();
      },
      describe: () => `${this.connectionName ?? "request"}:${method}`
    });
  }
  onReceiveNotification(method, parse, handler) {
    return this.withHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "notification" || message.method !== method) {
          return Handled.no(message);
        }
        const notification = parse(message.params);
        return await handler(notification, cx) ?? Handled.yes();
      },
      describe: () => `${this.connectionName ?? "notification"}:${method}`
    });
  }
  connect(stream, options) {
    return new Connection(stream, this.handlers, {
      ...options,
      fallbackHandlers: [
        ...options?.fallbackHandlers ?? [],
        ...this.fallbackHandlers
      ]
    });
  }
  connectWith(stream, op, options) {
    return this.connect(stream, options).runUntil(op);
  }
}

class RequestError extends Error {
  code;
  data;
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.name = "RequestError";
    this.data = data;
  }
  static parseError(data, additionalMessage) {
    return new RequestError(-32700, `Parse error${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static invalidRequest(data, additionalMessage) {
    return new RequestError(-32600, `Invalid request${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static methodNotFound(method) {
    return new RequestError(-32601, `"Method not found": ${method}`, {
      method
    });
  }
  static invalidParams(data, additionalMessage) {
    return new RequestError(-32602, `Invalid params${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static internalError(data, additionalMessage) {
    return new RequestError(-32603, `Internal error${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static requestCancelled(data, additionalMessage) {
    return new RequestError(-32800, `Request cancelled${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static authRequired(data, additionalMessage) {
    return new RequestError(-32000, `Authentication required${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static resourceNotFound(uri) {
    return new RequestError(-32002, `Resource not found${uri ? `: ${uri}` : ""}`, uri && { uri });
  }
  static sessionNotFound(sessionId) {
    return new RequestError(-32002, "Resource not found", {
      sessionId
    });
  }
  static unsupportedProtocolVersion(requested, supported) {
    return new RequestError(-32022, "Unsupported protocol version", {
      requested,
      supported: [...supported]
    });
  }
  toResult() {
    return {
      error: {
        code: this.code,
        message: this.message,
        data: this.data
      }
    };
  }
  toErrorResponse() {
    return {
      code: this.code,
      message: this.message,
      data: this.data
    };
  }
}
function protocolErrorResponse(error) {
  return {
    jsonrpc: "2.0",
    id: null,
    error: error.toErrorResponse()
  };
}

// node_modules/@agentclientprotocol/sdk/dist/core/stream-limits.js
var DEFAULT_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

class MessageTooLargeError extends Error {
  maxMessageBytes;
  constructor(maxMessageBytes) {
    super(`Incoming ACP data exceeds the configured ${maxMessageBytes} byte limit`);
    this.maxMessageBytes = maxMessageBytes;
    this.name = "MessageTooLargeError";
  }
}
function resolveMaxMessageBytes(value) {
  const maxMessageBytes = value ?? DEFAULT_MAX_MESSAGE_BYTES;
  if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes <= 0) {
    throw new RangeError("maxMessageBytes must be a positive safe integer");
  }
  return maxMessageBytes;
}

class MessageBuffer {
  #buffer = new Uint8Array(0);
  #length = 0;
  #maxMessageBytes;
  constructor(maxMessageBytes) {
    this.#maxMessageBytes = resolveMaxMessageBytes(maxMessageBytes);
  }
  get byteLength() {
    return this.#length;
  }
  get lastByte() {
    return this.#buffer[this.#length - 1];
  }
  #checkAppend(byteLength) {
    if (byteLength > this.#maxMessageBytes - this.#length) {
      this.clear();
      throw new MessageTooLargeError(this.#maxMessageBytes);
    }
  }
  append(bytes) {
    this.#checkAppend(bytes.byteLength);
    const length = this.#length + bytes.byteLength;
    if (length > this.#buffer.byteLength) {
      const capacity = Math.min(this.#maxMessageBytes, Math.max(length, this.#buffer.byteLength * 2, 1024));
      const buffer = new Uint8Array(capacity);
      buffer.set(this.#buffer.subarray(0, this.#length));
      this.#buffer = buffer;
    }
    this.#buffer.set(bytes, this.#length);
    this.#length = length;
  }
  take() {
    const bytes = this.#buffer.subarray(0, this.#length);
    this.clear();
    return bytes;
  }
  clear() {
    this.#buffer = new Uint8Array(0);
    this.#length = 0;
  }
}

// node_modules/@agentclientprotocol/sdk/dist/core/line-buffer.js
var newline = 10;
var carriageReturn = 13;

class LineBuffer {
  #pending;
  #maxMessageBytes;
  #splitOnCarriageReturn;
  #afterCarriageReturn = false;
  constructor(maxMessageBytes, { splitOnCarriageReturn = false } = {}) {
    this.#maxMessageBytes = resolveMaxMessageBytes(maxMessageBytes);
    this.#pending = new MessageBuffer(Math.min(Number.MAX_SAFE_INTEGER, this.#maxMessageBytes + 1));
    this.#splitOnCarriageReturn = splitOnCarriageReturn;
  }
  *push(chunk) {
    let start = 0;
    if (this.#afterCarriageReturn && chunk.byteLength > 0) {
      this.#afterCarriageReturn = false;
      if (chunk[0] === newline) {
        start = 1;
      }
    }
    let newlineIndex = chunk.indexOf(newline, start);
    let carriageReturnIndex = this.#splitOnCarriageReturn ? chunk.indexOf(carriageReturn, start) : -1;
    while (newlineIndex !== -1 || carriageReturnIndex !== -1) {
      if (carriageReturnIndex === -1 || newlineIndex !== -1 && newlineIndex < carriageReturnIndex) {
        yield this.#takeLine(chunk.subarray(start, newlineIndex));
        start = newlineIndex + 1;
        newlineIndex = chunk.indexOf(newline, start);
      } else {
        yield this.#takeLine(chunk.subarray(start, carriageReturnIndex));
        start = carriageReturnIndex + 1;
        if (start === chunk.byteLength) {
          this.#afterCarriageReturn = true;
        } else if (chunk[start] === newline) {
          start++;
          newlineIndex = chunk.indexOf(newline, start);
        }
        carriageReturnIndex = chunk.indexOf(carriageReturn, start);
      }
    }
    if (start < chunk.byteLength) {
      const tail = chunk.subarray(start);
      this.#checkLine(tail);
      this.#pending.append(tail);
    }
  }
  flush() {
    this.#afterCarriageReturn = false;
    if (this.#pending.byteLength === 0) {
      return;
    }
    return stripCarriageReturn(this.#pending.take());
  }
  clear() {
    this.#afterCarriageReturn = false;
    this.#pending.clear();
  }
  #takeLine(tail) {
    this.#checkLine(tail);
    if (this.#pending.byteLength === 0) {
      return stripCarriageReturn(tail);
    }
    this.#pending.append(tail);
    return stripCarriageReturn(this.#pending.take());
  }
  #checkLine(tail) {
    const lastByte = tail.byteLength > 0 ? tail[tail.byteLength - 1] : this.#pending.lastByte;
    const byteLength = this.#pending.byteLength + tail.byteLength - (lastByte === carriageReturn ? 1 : 0);
    if (byteLength > this.#maxMessageBytes) {
      this.clear();
      throw new MessageTooLargeError(this.#maxMessageBytes);
    }
  }
}
function stripCarriageReturn(line) {
  return line[line.byteLength - 1] === carriageReturn ? line.subarray(0, -1) : line;
}

// node_modules/@agentclientprotocol/sdk/dist/core/stream.js
function failureAfterQueued() {
  let waiting;
  return {
    fail(controller, error) {
      if (waiting) {
        return;
      }
      if ((controller.desiredSize ?? 1) > 0) {
        controller.error(error);
      } else {
        waiting = { error };
      }
    },
    pull(controller) {
      if (waiting) {
        controller.error(waiting.error);
      }
    }
  };
}
function ndJsonStream(output, input, options = {}) {
  const maxMessageBytes = resolveMaxMessageBytes(options.maxMessageBytes);
  const textEncoder = new TextEncoder;
  const textDecoder = new TextDecoder;
  let cancelled = false;
  let inputReader;
  let outputWrite = Promise.resolve();
  const failure = failureAfterQueued();
  const writeJson = (message) => {
    const content = JSON.stringify(message) + `
`;
    const write = outputWrite.then(async () => {
      const writer = output.getWriter();
      try {
        await writer.write(textEncoder.encode(content));
      } finally {
        writer.releaseLock();
      }
    });
    outputWrite = write.catch(() => {});
    return write;
  };
  const readable = new ReadableStream({
    async start(controller) {
      const lines = new LineBuffer(maxMessageBytes);
      const enqueueLine = async (lineBytes) => {
        const trimmedLine = textDecoder.decode(lineBytes).trim();
        if (!trimmedLine) {
          return;
        }
        let message;
        try {
          message = JSON.parse(trimmedLine);
        } catch {
          await writeJson(protocolErrorResponse(RequestError.parseError()));
          return;
        }
        if (Array.isArray(message)) {
          await writeJson(protocolErrorResponse(RequestError.invalidRequest(undefined, "JSON-RPC batches are not supported")));
        } else if (isRecord(message)) {
          controller.enqueue(message);
        } else {
          await writeJson(protocolErrorResponse(RequestError.invalidRequest(message)));
        }
      };
      const reader = input.getReader();
      inputReader = reader;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (cancelled) {
            return;
          }
          if (done) {
            break;
          }
          if (!value) {
            continue;
          }
          for (const line of lines.push(value)) {
            await enqueueLine(line);
            if (cancelled) {
              return;
            }
          }
        }
        if (cancelled) {
          return;
        }
        const lastLine = lines.flush();
        if (lastLine) {
          await enqueueLine(lastLine);
        }
      } catch (err) {
        if (cancelled) {
          return;
        }
        failure.fail(controller, err);
        reader.cancel(err).catch(() => {});
        return;
      } finally {
        lines.clear();
        if (inputReader === reader) {
          inputReader = undefined;
        }
        reader.releaseLock();
      }
      if (cancelled) {
        return;
      }
      controller.close();
    },
    pull(controller) {
      failure.pull(controller);
    },
    cancel(reason) {
      cancelled = true;
      return inputReader?.cancel(reason);
    }
  });
  const writable = new WritableStream({
    write(message) {
      return writeJson(message);
    }
  });
  return { readable, writable };
}

// node_modules/@agentclientprotocol/sdk/dist/v1/unstable/schema/index.js
var AGENT_METHODS = {
  initialize: "initialize",
  authenticate: "authenticate",
  providers_list: "providers/list",
  providers_set: "providers/set",
  providers_disable: "providers/disable",
  session_new: "session/new",
  session_load: "session/load",
  session_set_mode: "session/set_mode",
  session_set_config_option: "session/set_config_option",
  session_prompt: "session/prompt",
  session_cancel: "session/cancel",
  mcp_message: "mcp/message",
  session_list: "session/list",
  session_delete: "session/delete",
  session_fork: "session/fork",
  session_rewind: "session/rewind",
  session_archive: "session/archive",
  session_unarchive: "session/unarchive",
  session_status: "session/status",
  session_options: "session/options",
  session_set_title: "session/set_title",
  session_resume: "session/resume",
  session_close: "session/close",
  logout: "logout",
  auth_status: "auth/status",
  quota_status: "quota/status"
};
var CLIENT_METHODS = {
  session_request_permission: "session/request_permission",
  session_update: "session/update",
  fs_write_text_file: "fs/write_text_file",
  fs_read_text_file: "fs/read_text_file",
  terminal_create: "terminal/create",
  terminal_output: "terminal/output",
  terminal_release: "terminal/release",
  terminal_wait_for_exit: "terminal/wait_for_exit",
  terminal_kill: "terminal/kill",
  mcp_message: "mcp/message",
  elicitation_create: "elicitation/create",
  elicitation_complete: "elicitation/complete",
  auth_status_update: "auth/status_update",
  quota_status_update: "quota/status_update"
};
var PROTOCOL_METHODS = {
  cancel_request: "$/cancel_request"
};
var PROXY_METHODS = {
  proxy_initialize: "proxy/initialize",
  proxy_successor: "proxy/successor"
};
var PROTOCOL_VERSION = 1;

// node_modules/@agentclientprotocol/sdk/dist/core/schema-deserialize.js
import * as z from "zod/v4";
var skippedItem = Symbol("skippedItem");
function parseNested(schema, value, context) {
  const result = schema["~standard"].validate(value);
  if (result instanceof Promise) {
    result.catch(() => {});
    return schema.parse(value);
  }
  if (!result.issues)
    return result.value;
  for (const issue of result.issues) {
    context.addIssue({ ...issue, input: value });
  }
  return z.NEVER;
}
function defaultOnError(schema, fallback) {
  return schema.catch(fallback);
}
function requiredDefaultOnError(schema, fallback) {
  const schemaWithCatch = schema.catch(fallback);
  return z.unknown().transform((value, context) => {
    if (value !== undefined)
      return schemaWithCatch.parse(value);
    context.addIssue({
      code: "custom",
      message: "Required value is missing"
    });
    return z.NEVER;
  });
}
function stringTag(value, key) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  const tag = value[key];
  return typeof tag === "string" ? tag : undefined;
}
function excludeKnownTags(schema, key, knownTags) {
  return schema.superRefine((value, context) => {
    const tag = stringTag(value, key);
    if (tag !== undefined && knownTags.includes(tag)) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: `${key} ${JSON.stringify(tag)} is reserved by a known variant, ` + `but the value does not match that variant's schema`
      });
    }
  });
}
function literalTag(option, key) {
  if (option instanceof z.ZodIntersection) {
    return literalTag(option.def.left, key) ?? literalTag(option.def.right, key);
  }
  if (option instanceof z.ZodObject) {
    const field = option.shape[key];
    if (field instanceof z.ZodLiteral)
      return field.value;
  }
  return;
}
function selectOptionsByTag(schema, key) {
  if (!(schema instanceof z.ZodUnion))
    return () => schema;
  const { options } = schema;
  const tags = options.map((option) => literalTag(option, key));
  const optionsFor = (tag) => z.union(options.filter((_, index) => tags[index] === undefined || tags[index] === tag));
  const byTag = new Map;
  for (const tag of tags) {
    if (tag !== undefined)
      byTag.set(tag, optionsFor(tag));
  }
  const untagged = optionsFor(undefined);
  return (tag) => tag === undefined ? schema : byTag.get(tag) ?? untagged;
}
function preserveCustomPayload(schema, key, knownTags) {
  const selectOptions = selectOptionsByTag(schema, key);
  return z.unknown().transform((value, context) => {
    const tag = stringTag(value, key);
    const parsed = parseNested(selectOptions(tag), value, context);
    if (parsed === z.NEVER)
      return z.NEVER;
    const output = parsed;
    if (tag !== undefined && !knownTags.includes(tag)) {
      const raw = value;
      for (const [property, rawValue] of Object.entries(raw)) {
        if (property === "__proto__")
          continue;
        if (!Object.hasOwn(output, property))
          output[property] = rawValue;
      }
    }
    return output;
  });
}
function defaultOnErrorOptionalStringTag(schema, key) {
  return z.preprocess((value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    const record = value;
    const tag = record[key];
    if (tag === undefined || tag === null || typeof tag === "string") {
      return value;
    }
    const normalized = { ...record };
    delete normalized[key];
    return normalized;
  }, schema);
}
function vecSkipError(itemSchema) {
  return z.array(itemSchema.catch(skippedItem)).transform((items) => items.filter((item) => item !== skippedItem));
}
function defaultOnNull(schema, empty) {
  return z.preprocess((value) => value === null ? empty() : value, schema);
}
function wideInt() {
  return z.number().refine(Number.isInteger, {
    error: "Invalid input: expected int, received number"
  });
}
function untaggedFallback(schema, key, rule) {
  return z.unknown().transform((value, context) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const tag = value[key];
      const rejected = "reserved" in rule ? typeof tag === "string" && rule.reserved.includes(tag) : tag !== undefined && !(typeof tag === "string" && rule.allowed.includes(tag));
      if (rejected) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "reserved" in rule ? `${key} ${JSON.stringify(tag)} is reserved by another ` + `variant, but the value does not match that variant's schema` : `${key} ${JSON.stringify(tag)} does not select this ` + `variant: omit it or use one of ${JSON.stringify(rule.allowed)}`
        });
        return z.NEVER;
      }
    }
    return parseNested(schema, value, context);
  });
}
function requireCompanionKey(schema, key, companion) {
  return schema.superRefine((value, context) => {
    if (stringTag(value, key) === undefined)
      return;
    if (stringTag(value, companion) !== undefined)
      return;
    context.addIssue({
      code: "custom",
      path: [companion],
      message: `\`${companion}\` is required when \`${key}\` is present`
    });
  });
}

// node_modules/@agentclientprotocol/sdk/dist/v1/unstable/schema/zod.gen.js
import * as z2 from "zod/v4";
var zRequestId = z2.union([wideInt(), z2.string()]).nullable();
var zSessionId = z2.string();
var zWriteTextFileRequest = z2.object({
  sessionId: zSessionId,
  path: z2.string(),
  content: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zReadTextFileRequest = z2.object({
  sessionId: zSessionId,
  path: z2.string(),
  line: z2.int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  limit: z2.int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zToolCallId = z2.string();
var zToolKind = z2.union([
  z2.literal("read"),
  z2.literal("edit"),
  z2.literal("delete"),
  z2.literal("move"),
  z2.literal("search"),
  z2.literal("execute"),
  z2.literal("think"),
  z2.literal("fetch"),
  z2.literal("switch_mode"),
  z2.literal("other")
]);
var zToolCallStatus = z2.union([
  z2.literal("pending"),
  z2.literal("in_progress"),
  z2.literal("completed"),
  z2.literal("failed")
]);
var zRole = z2.union([z2.literal("assistant"), z2.literal("user")]);
var zAnnotations = z2.object({
  audience: defaultOnError(vecSkipError(zRole).nullish(), () => {
    return;
  }),
  lastModified: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  priority: defaultOnError(z2.number().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zTextContent = z2.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => {
    return;
  }),
  text: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zImageContent = z2.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => {
    return;
  }),
  data: z2.string(),
  mimeType: z2.string(),
  uri: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAudioContent = z2.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => {
    return;
  }),
  data: z2.string(),
  mimeType: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zResourceLink = z2.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  mimeType: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  name: z2.string(),
  size: defaultOnError(wideInt().nullish(), () => {
    return;
  }),
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  uri: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zTextResourceContents = z2.object({
  mimeType: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  text: z2.string(),
  uri: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zBlobResourceContents = z2.object({
  blob: z2.string(),
  mimeType: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  uri: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zEmbeddedResourceResource = z2.union([
  zTextResourceContents,
  zBlobResourceContents
]);
var zEmbeddedResource = z2.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => {
    return;
  }),
  resource: zEmbeddedResourceResource,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zContentBlock = z2.union([
  zTextContent.and(z2.object({
    type: z2.literal("text")
  })),
  zImageContent.and(z2.object({
    type: z2.literal("image")
  })),
  zAudioContent.and(z2.object({
    type: z2.literal("audio")
  })),
  zResourceLink.and(z2.object({
    type: z2.literal("resource_link")
  })),
  zEmbeddedResource.and(z2.object({
    type: z2.literal("resource")
  }))
]);
var zContent = z2.object({
  content: zContentBlock,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zDiff = z2.object({
  path: z2.string(),
  oldText: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  newText: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zTerminalId = z2.string();
var zTerminal = z2.object({
  terminalId: zTerminalId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionReference = z2.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zToolCallContent = z2.union([
  zContent.and(z2.object({
    type: z2.literal("content")
  })),
  zDiff.and(z2.object({
    type: z2.literal("diff")
  })),
  zTerminal.and(z2.object({
    type: z2.literal("terminal")
  })),
  zSessionReference.and(z2.object({
    type: z2.literal("session")
  }))
]);
var zToolCallLocation = z2.object({
  path: z2.string(),
  line: defaultOnError(z2.int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zToolCallUpdate = z2.object({
  toolCallId: zToolCallId,
  kind: defaultOnError(zToolKind.nullish(), () => {
    return;
  }),
  status: defaultOnError(zToolCallStatus.nullish(), () => {
    return;
  }),
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  name: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  content: defaultOnError(vecSkipError(zToolCallContent).nullish(), () => {
    return;
  }),
  locations: defaultOnError(vecSkipError(zToolCallLocation).nullish(), () => {
    return;
  }),
  rawInput: defaultOnError(z2.unknown().optional(), () => {
    return;
  }),
  rawOutput: defaultOnError(z2.unknown().optional(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPermissionOptionId = z2.string();
var zPermissionOptionKind = z2.union([
  z2.literal("allow_once"),
  z2.literal("allow_always"),
  z2.literal("reject_once"),
  z2.literal("reject_always")
]);
var zPermissionOption = z2.object({
  optionId: zPermissionOptionId,
  name: z2.string(),
  kind: zPermissionOptionKind,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zRequestPermissionRequest = z2.object({
  sessionId: zSessionId,
  toolCall: zToolCallUpdate,
  options: z2.array(zPermissionOption),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zEnvVariable = z2.object({
  name: z2.string(),
  value: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCreateTerminalRequest = z2.object({
  sessionId: zSessionId,
  command: z2.string(),
  args: defaultOnNull(z2.array(z2.string()), () => []).optional(),
  env: defaultOnNull(z2.array(zEnvVariable), () => []).optional(),
  cwd: z2.string().nullish(),
  outputByteLimit: wideInt().gte(0).nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zTerminalOutputRequest = z2.object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zReleaseTerminalRequest = z2.object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zWaitForTerminalExitRequest = z2.object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zKillTerminalRequest = z2.object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zElicitationSessionScope = z2.object({
  sessionId: zSessionId,
  toolCallId: defaultOnError(zToolCallId.nullish(), () => {
    return;
  })
});
var zElicitationRequestScope = z2.object({
  requestId: zRequestId
});
var zElicitationSchemaType = z2.literal("object");
var zStringFormat = z2.union([
  z2.literal("email"),
  z2.literal("uri"),
  z2.literal("date"),
  z2.literal("date-time")
]);
var zEnumOption = z2.object({
  const: z2.string(),
  title: z2.string(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zStringPropertySchema = z2.object({
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  minLength: z2.int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  maxLength: z2.int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  pattern: z2.string().nullish(),
  format: zStringFormat.nullish(),
  default: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  enum: z2.array(z2.string()).nullish(),
  oneOf: z2.array(zEnumOption).nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zNumberPropertySchema = z2.object({
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  minimum: z2.number().nullish(),
  maximum: z2.number().nullish(),
  default: defaultOnError(z2.number().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zIntegerPropertySchema = z2.object({
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  minimum: wideInt().nullish(),
  maximum: wideInt().nullish(),
  default: defaultOnError(wideInt().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zBooleanPropertySchema = z2.object({
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  default: defaultOnError(z2.boolean().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zStringMultiSelectItems = z2.object({
  enum: z2.array(z2.string()),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zTitledMultiSelectItems = z2.object({
  anyOf: z2.array(zEnumOption),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMultiSelectItems = preserveCustomPayload(z2.union([
  zStringMultiSelectItems.and(z2.object({
    type: z2.literal("string")
  })),
  excludeKnownTags(z2.object({
    type: z2.string()
  }), "type", ["string"]),
  zTitledMultiSelectItems
]), "type", ["string"]);
var zMultiSelectPropertySchema = z2.object({
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  minItems: wideInt().gte(0).nullish(),
  maxItems: wideInt().gte(0).nullish(),
  items: zMultiSelectItems,
  default: defaultOnError(vecSkipError(z2.string()).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zElicitationPropertySchema = preserveCustomPayload(z2.union([
  zStringPropertySchema.and(z2.object({
    type: z2.literal("string")
  })),
  zNumberPropertySchema.and(z2.object({
    type: z2.literal("number")
  })),
  zIntegerPropertySchema.and(z2.object({
    type: z2.literal("integer")
  })),
  zBooleanPropertySchema.and(z2.object({
    type: z2.literal("boolean")
  })),
  zMultiSelectPropertySchema.and(z2.object({
    type: z2.literal("array")
  })),
  excludeKnownTags(z2.object({
    type: z2.string()
  }), "type", ["array", "boolean", "integer", "number", "string"])
]), "type", ["array", "boolean", "integer", "number", "string"]);
var zElicitationSchema = z2.object({
  type: defaultOnError(zElicitationSchemaType.optional().default("object"), () => "object"),
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  properties: z2.record(z2.string(), zElicitationPropertySchema).optional().default({}),
  required: z2.array(z2.string()).nullish(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zElicitationFormMode = z2.intersection(z2.union([zElicitationSessionScope, zElicitationRequestScope]), z2.object({
  requestedSchema: zElicitationSchema
}));
var zElicitationId = z2.string();
var zElicitationUrlMode = z2.intersection(z2.union([zElicitationSessionScope, zElicitationRequestScope]), z2.object({
  elicitationId: zElicitationId,
  url: z2.url()
}));
var zCreateElicitationRequest = preserveCustomPayload(z2.intersection(z2.union([
  zElicitationFormMode.and(z2.object({
    mode: z2.literal("form")
  })),
  zElicitationUrlMode.and(z2.object({
    mode: z2.literal("url")
  })),
  excludeKnownTags(z2.intersection(z2.union([zElicitationSessionScope, zElicitationRequestScope]), z2.object({
    mode: z2.string()
  })), "mode", ["form", "url"])
]), z2.object({
  message: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
})), "mode", ["form", "url"]);
var zMcpServerAcpId = z2.string();
var zMcpRequestId = z2.string();
var zMessageMcpRequest = requireCompanionKey(z2.object({
  serverId: zMcpServerAcpId,
  requestId: zMcpRequestId,
  method: z2.string(),
  params: z2.record(z2.string(), z2.unknown()).nullish(),
  sessionId: zSessionId.nullish(),
  toolCallId: defaultOnError(zToolCallId.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
}), "toolCallId", "sessionId");
var zExtRequest = z2.unknown();
var zAgentRequest = z2.object({
  id: zRequestId,
  method: z2.string(),
  params: z2.union([
    zWriteTextFileRequest,
    zReadTextFileRequest,
    zRequestPermissionRequest,
    zCreateTerminalRequest,
    zTerminalOutputRequest,
    zReleaseTerminalRequest,
    zWaitForTerminalExitRequest,
    zKillTerminalRequest,
    zCreateElicitationRequest,
    zMessageMcpRequest,
    zExtRequest
  ]).nullish()
});
var zProtocolVersion = z2.int().gte(0).lte(65535);
var zPromptCapabilities = z2.object({
  image: defaultOnError(z2.boolean().optional().default(false), () => false),
  audio: defaultOnError(z2.boolean().optional().default(false), () => false),
  embeddedContext: defaultOnError(z2.boolean().optional().default(false), () => false),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMcpCapabilities = z2.object({
  http: defaultOnError(z2.boolean().optional().default(false), () => false),
  sse: defaultOnError(z2.boolean().optional().default(false), () => false),
  acp: defaultOnError(z2.boolean().optional().default(false), () => false),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionListCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionDeleteCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionAdditionalDirectoriesCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionSystemPromptOverrideCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionSystemPromptModeCapabilities = z2.object({
  override: defaultOnError(zSessionSystemPromptOverrideCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionSystemPromptCapabilities = z2.object({
  mode: defaultOnError(zSessionSystemPromptModeCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionForkCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionArchiveCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionStatusCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionOptionsCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionTitleCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionResumeCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionCloseCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionCapabilities = z2.object({
  list: defaultOnError(zSessionListCapabilities.nullish(), () => {
    return;
  }),
  delete: defaultOnError(zSessionDeleteCapabilities.nullish(), () => {
    return;
  }),
  additionalDirectories: defaultOnError(zSessionAdditionalDirectoriesCapabilities.nullish(), () => {
    return;
  }),
  systemPrompt: defaultOnError(zSessionSystemPromptCapabilities.nullish(), () => {
    return;
  }),
  fork: defaultOnError(zSessionForkCapabilities.nullish(), () => {
    return;
  }),
  archive: defaultOnError(zSessionArchiveCapabilities.nullish(), () => {
    return;
  }),
  status: defaultOnError(zSessionStatusCapabilities.nullish(), () => {
    return;
  }),
  options: defaultOnError(zSessionOptionsCapabilities.nullish(), () => {
    return;
  }),
  title: defaultOnError(zSessionTitleCapabilities.nullish(), () => {
    return;
  }),
  resume: defaultOnError(zSessionResumeCapabilities.nullish(), () => {
    return;
  }),
  close: defaultOnError(zSessionCloseCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthStatusCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zLogoutCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAgentAuthCapabilities = z2.object({
  status: defaultOnError(zAuthStatusCapabilities.nullish(), () => {
    return;
  }),
  logout: defaultOnError(zLogoutCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zProvidersCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zQuotaCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAgentCapabilities = z2.object({
  loadSession: defaultOnError(z2.boolean().optional().default(false), () => false),
  promptCapabilities: defaultOnError(zPromptCapabilities.optional().default({
    image: false,
    audio: false,
    embeddedContext: false
  }), () => ({
    image: false,
    audio: false,
    embeddedContext: false
  })),
  mcpCapabilities: defaultOnError(zMcpCapabilities.optional().default({
    http: false,
    sse: false,
    acp: false
  }), () => ({
    http: false,
    sse: false,
    acp: false
  })),
  sessionCapabilities: defaultOnError(zSessionCapabilities.optional().default({}), () => ({})),
  auth: defaultOnError(zAgentAuthCapabilities.optional().default({}), () => ({})),
  providers: defaultOnError(zProvidersCapabilities.nullish(), () => {
    return;
  }),
  quota: defaultOnError(zQuotaCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthMethodId = z2.string();
var zAuthMethodTerminal = z2.object({
  id: zAuthMethodId,
  name: z2.string(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  args: defaultOnNull(z2.array(z2.string()), () => []).optional(),
  env: defaultOnNull(z2.record(z2.string(), z2.string()), () => ({})).optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthMethodAgent = z2.object({
  id: zAuthMethodId,
  name: z2.string(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthMethod = z2.union([
  zAuthMethodTerminal.and(z2.object({
    type: z2.literal("terminal")
  })),
  zAuthMethodAgent
]);
var zImplementation = z2.object({
  name: z2.string(),
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  version: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zInitializeResponse = z2.object({
  protocolVersion: zProtocolVersion,
  agentCapabilities: defaultOnError(zAgentCapabilities.optional().default({
    loadSession: false,
    promptCapabilities: {
      image: false,
      audio: false,
      embeddedContext: false
    },
    mcpCapabilities: {
      http: false,
      sse: false,
      acp: false
    },
    sessionCapabilities: {},
    auth: {}
  }), () => ({
    loadSession: false,
    promptCapabilities: {
      image: false,
      audio: false,
      embeddedContext: false
    },
    mcpCapabilities: {
      http: false,
      sse: false,
      acp: false
    },
    sessionCapabilities: {},
    auth: {}
  })),
  authMethods: defaultOnError(vecSkipError(zAuthMethod).optional().default([]), () => []),
  agentInfo: defaultOnError(zImplementation.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthenticateResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zProviderId = z2.string();
var zLlmProtocol = z2.union([
  z2.literal("anthropic"),
  z2.literal("openai"),
  z2.literal("azure"),
  z2.literal("vertex"),
  z2.literal("bedrock"),
  z2.string()
]);
var zProviderCurrentConfig = z2.object({
  apiType: zLlmProtocol,
  baseUrl: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zProviderInfo = z2.object({
  providerId: zProviderId,
  supported: requiredDefaultOnError(vecSkipError(zLlmProtocol), () => []),
  required: z2.boolean(),
  current: zProviderCurrentConfig.nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zListProvidersResponse = z2.object({
  providers: z2.array(zProviderInfo),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetProviderResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zDisableProviderResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zLogoutResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthState = z2.union([
  z2.literal("authenticated"),
  z2.literal("unauthenticated"),
  z2.literal("not_required"),
  z2.literal("unknown"),
  z2.string()
]);
var zAuthAccount = z2.object({
  label: z2.string(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  active: defaultOnError(z2.boolean().nullish(), () => {
    return;
  }),
  name: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  email: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  organization: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthStatusResponse = z2.object({
  state: zAuthState,
  accounts: defaultOnError(vecSkipError(zAuthAccount).optional(), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zQuotaPoolId = z2.string();
var zQuotaPoolState = z2.union([
  z2.literal("available"),
  z2.literal("exhausted"),
  z2.literal("unavailable"),
  z2.string()
]);
var zQuotaMeterId = z2.string();
var zQuotaMeterStatus = z2.union([
  z2.literal("ok"),
  z2.literal("warning"),
  z2.literal("exceeded"),
  z2.string()
]);
var zQuotaMeter = z2.object({
  meterId: zQuotaMeterId,
  label: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  usedPercent: defaultOnError(z2.number().nullish(), () => {
    return;
  }),
  used: defaultOnError(z2.number().nullish(), () => {
    return;
  }),
  limit: defaultOnError(z2.number().nullish(), () => {
    return;
  }),
  remaining: defaultOnError(z2.number().nullish(), () => {
    return;
  }),
  unit: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  window: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  resetsAt: defaultOnError(z2.iso.datetime({ offset: true }).nullish(), () => {
    return;
  }),
  status: defaultOnError(zQuotaMeterStatus.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zQuotaPool = z2.object({
  poolId: zQuotaPoolId,
  label: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  url: defaultOnError(z2.url().nullish(), () => {
    return;
  }),
  state: defaultOnError(zQuotaPoolState.nullish(), () => {
    return;
  }),
  meters: requiredDefaultOnError(vecSkipError(zQuotaMeter), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zQuotaStatusResponse = z2.object({
  pools: requiredDefaultOnError(vecSkipError(zQuotaPool), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionModeId = z2.string();
var zSessionMode = z2.object({
  id: zSessionModeId,
  name: z2.string(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionModeState = z2.object({
  currentModeId: zSessionModeId,
  availableModes: requiredDefaultOnError(vecSkipError(zSessionMode), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionConfigId = z2.string();
var zSessionConfigOptionCategory = z2.union([
  z2.literal("mode"),
  z2.literal("model"),
  z2.literal("model_config"),
  z2.literal("speed"),
  z2.literal("thought_level"),
  z2.string()
]);
var zSessionConfigValueId = z2.string();
var zSessionConfigSelectOption = z2.object({
  value: zSessionConfigValueId,
  name: z2.string(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionConfigGroupId = z2.string();
var zSessionConfigSelectGroup = z2.object({
  group: zSessionConfigGroupId,
  name: z2.string(),
  options: requiredDefaultOnError(vecSkipError(zSessionConfigSelectOption), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionConfigSelectOptions = z2.union([
  z2.array(zSessionConfigSelectOption),
  z2.array(zSessionConfigSelectGroup)
]);
var zSessionConfigSelect = z2.object({
  currentValue: zSessionConfigValueId,
  options: zSessionConfigSelectOptions
});
var zSessionConfigBoolean = z2.object({
  currentValue: z2.boolean()
});
var zSessionConfigOption = z2.intersection(z2.union([
  zSessionConfigSelect.and(z2.object({
    type: z2.literal("select")
  })),
  zSessionConfigBoolean.and(z2.object({
    type: z2.literal("boolean")
  }))
]), z2.object({
  id: zSessionConfigId,
  name: z2.string(),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  category: defaultOnError(zSessionConfigOptionCategory.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
}));
var zNewSessionResponse = z2.object({
  sessionId: zSessionId,
  modes: defaultOnError(zSessionModeState.nullish(), () => {
    return;
  }),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zLoadSessionResponse = z2.object({
  modes: defaultOnError(zSessionModeState.nullish(), () => {
    return;
  }),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionInfo = z2.object({
  sessionId: zSessionId,
  cwd: z2.string(),
  additionalDirectories: defaultOnError(vecSkipError(z2.string()).optional(), () => []),
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  updatedAt: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  archived: defaultOnError(z2.boolean().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zListSessionsResponse = z2.object({
  sessions: requiredDefaultOnError(vecSkipError(zSessionInfo), () => []),
  nextCursor: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zDeleteSessionResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zForkSessionResponse = z2.object({
  sessionId: zSessionId,
  modes: defaultOnError(zSessionModeState.nullish(), () => {
    return;
  }),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zRewindSessionResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zArchiveSessionResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zUnarchiveSessionResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionStatus = z2.union([
  z2.literal("open"),
  z2.literal("saved"),
  z2.string()
]);
var zSessionStatusResponse = z2.object({
  status: zSessionStatus,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionOptionsResponse = z2.object({
  modes: defaultOnError(zSessionModeState.nullish(), () => {
    return;
  }),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetSessionTitleResponse = z2.object({
  title: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zResumeSessionResponse = z2.object({
  modes: defaultOnError(zSessionModeState.nullish(), () => {
    return;
  }),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCloseSessionResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetSessionModeResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetSessionConfigOptionResponse = z2.object({
  configOptions: requiredDefaultOnError(vecSkipError(zSessionConfigOption), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zStopReason = z2.union([
  z2.literal("end_turn"),
  z2.literal("max_tokens"),
  z2.literal("max_turn_requests"),
  z2.literal("refusal"),
  z2.literal("cancelled")
]);
var zUsage = z2.object({
  totalTokens: wideInt().gte(0),
  inputTokens: wideInt().gte(0),
  outputTokens: wideInt().gte(0),
  thoughtTokens: defaultOnError(wideInt().gte(0).nullish(), () => {
    return;
  }),
  cachedReadTokens: defaultOnError(wideInt().gte(0).nullish(), () => {
    return;
  }),
  cachedWriteTokens: defaultOnError(wideInt().gte(0).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPromptResponse = z2.object({
  stopReason: zStopReason,
  usage: defaultOnError(zUsage.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zExtResponse = z2.unknown();
var zErrorCode = z2.union([
  z2.literal(-32700),
  z2.literal(-32600),
  z2.literal(-32601),
  z2.literal(-32602),
  z2.literal(-32603),
  z2.literal(-32800),
  z2.literal(-32000),
  z2.literal(-32002),
  z2.literal(-32003),
  z2.literal(-32004),
  z2.int().min(-2147483648, {
    error: "Invalid value: Expected int32 to be >= -2147483648"
  }).max(2147483647, {
    error: "Invalid value: Expected int32 to be <= 2147483647"
  })
]);
var zError = z2.object({
  code: zErrorCode,
  message: z2.string(),
  data: defaultOnError(z2.unknown().optional(), () => {
    return;
  })
});
var zAgentResponse = z2.union([
  z2.object({
    id: zRequestId,
    result: z2.union([
      zInitializeResponse,
      zAuthenticateResponse,
      zListProvidersResponse,
      zSetProviderResponse,
      zDisableProviderResponse,
      zLogoutResponse,
      zAuthStatusResponse,
      zQuotaStatusResponse,
      zNewSessionResponse,
      zLoadSessionResponse,
      zListSessionsResponse,
      zDeleteSessionResponse,
      zForkSessionResponse,
      zRewindSessionResponse,
      zArchiveSessionResponse,
      zUnarchiveSessionResponse,
      zSessionStatusResponse,
      zSessionOptionsResponse,
      zSetSessionTitleResponse,
      zResumeSessionResponse,
      zCloseSessionResponse,
      zSetSessionModeResponse,
      zSetSessionConfigOptionResponse,
      zPromptResponse,
      zExtResponse
    ])
  }),
  z2.object({
    id: zRequestId,
    error: zError
  })
]);
var zMessageId = z2.string();
var zContentChunk = z2.object({
  content: zContentBlock,
  messageId: defaultOnError(zMessageId.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zToolCall = z2.object({
  toolCallId: zToolCallId,
  title: z2.string(),
  name: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  kind: defaultOnError(zToolKind.optional(), () => {
    return;
  }),
  status: defaultOnError(zToolCallStatus.optional(), () => {
    return;
  }),
  content: defaultOnError(vecSkipError(zToolCallContent).optional(), () => []),
  locations: defaultOnError(vecSkipError(zToolCallLocation).optional(), () => []),
  rawInput: defaultOnError(z2.unknown().optional(), () => {
    return;
  }),
  rawOutput: defaultOnError(z2.unknown().optional(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPlanEntryPriority = z2.union([
  z2.literal("high"),
  z2.literal("medium"),
  z2.literal("low")
]);
var zPlanEntryStatus = z2.union([
  z2.literal("pending"),
  z2.literal("in_progress"),
  z2.literal("completed")
]);
var zPlanEntry = z2.object({
  content: z2.string(),
  priority: zPlanEntryPriority,
  status: zPlanEntryStatus,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPlan = z2.object({
  entries: requiredDefaultOnError(vecSkipError(zPlanEntry), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPlanId = z2.string();
var zPlanItems = z2.object({
  planId: zPlanId,
  entries: requiredDefaultOnError(vecSkipError(zPlanEntry), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPlanMarkdown = z2.object({
  planId: zPlanId,
  content: z2.string(),
  path: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPlanUpdateContent = z2.union([
  zPlanItems.and(z2.object({
    type: z2.literal("items")
  })),
  zPlanMarkdown.and(z2.object({
    type: z2.literal("markdown")
  }))
]);
var zPlanUpdate = z2.object({
  plan: zPlanUpdateContent,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPlanRemoved = z2.object({
  planId: zPlanId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zUnstructuredCommandInput = z2.object({
  hint: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAvailableCommandInput = zUnstructuredCommandInput;
var zAvailableCommand = z2.object({
  name: z2.string(),
  description: z2.string(),
  input: defaultOnError(zAvailableCommandInput.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAvailableCommandsUpdate = z2.object({
  availableCommands: requiredDefaultOnError(vecSkipError(zAvailableCommand), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCurrentModeUpdate = z2.object({
  currentModeId: zSessionModeId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zConfigOptionUpdate = z2.object({
  configOptions: requiredDefaultOnError(vecSkipError(zSessionConfigOption), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionInfoUpdate = z2.object({
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  updatedAt: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCost = z2.object({
  amount: z2.number(),
  currency: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zUsageUpdate = z2.object({
  used: wideInt().gte(0),
  size: wideInt().gte(0),
  cost: defaultOnError(zCost.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zNoticeSeverity = z2.union([
  z2.literal("info"),
  z2.literal("warning"),
  z2.literal("error"),
  z2.string()
]);
var zNotice = z2.object({
  severity: zNoticeSeverity,
  title: z2.string().min(1),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCompactionId = z2.string();
var zCompactionStatus = z2.union([
  z2.literal("in_progress"),
  z2.literal("completed"),
  z2.literal("failed"),
  z2.literal("cancelled"),
  z2.string()
]);
var zCompactionUpdate = z2.object({
  compactionId: zCompactionId,
  status: zCompactionStatus,
  summary: defaultOnError(vecSkipError(zContentBlock).nullish(), () => {
    return;
  }),
  error: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCompactionSummaryChunk = z2.object({
  compactionId: zCompactionId,
  content: zContentBlock,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPromptSuggestion = z2.object({
  prompt: z2.array(zContentBlock).min(1),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPromptSuggestionsUpdate = z2.object({
  suggestions: vecSkipError(zPromptSuggestion),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCursorId = z2.string();
var zCursorForkCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCursorRewindCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCursorCapabilities = z2.object({
  fork: defaultOnError(zCursorForkCapabilities.nullish(), () => {
    return;
  }),
  rewind: defaultOnError(zCursorRewindCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCursorAnchorPosition = z2.union([
  z2.literal("before"),
  z2.literal("after"),
  z2.string()
]);
var zCursorMessageAnchor = z2.object({
  messageId: zMessageId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCursorToolCallAnchor = z2.object({
  toolCallId: zToolCallId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCursorCompactionAnchor = z2.object({
  compactionId: zCompactionId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCursorAnchor = preserveCustomPayload(z2.union([
  zCursorMessageAnchor.and(z2.object({
    type: z2.literal("user_message")
  })),
  zCursorMessageAnchor.and(z2.object({
    type: z2.literal("agent_message")
  })),
  zCursorMessageAnchor.and(z2.object({
    type: z2.literal("agent_thought")
  })),
  zCursorMessageAnchor.and(z2.object({
    type: z2.literal("session_message")
  })),
  zCursorToolCallAnchor.and(z2.object({
    type: z2.literal("tool_call")
  })),
  zCursorCompactionAnchor.and(z2.object({
    type: z2.literal("compaction")
  })),
  excludeKnownTags(z2.object({
    type: z2.string()
  }), "type", [
    "agent_message",
    "agent_thought",
    "compaction",
    "session_message",
    "tool_call",
    "user_message"
  ])
]), "type", [
  "agent_message",
  "agent_thought",
  "compaction",
  "session_message",
  "tool_call",
  "user_message"
]);
var zCursorUpdate = z2.object({
  cursorId: zCursorId,
  capabilities: defaultOnError(zCursorCapabilities.nullish(), () => {
    return;
  }),
  anchor: zCursorAnchor.nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionRewound = z2.object({
  cursorId: zCursorId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionCancelCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSubagentSessionCapabilities = z2.object({
  cancel: defaultOnError(zSessionCancelCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zRunningStateUpdate = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zErrorStopReason = z2.object({
  error: defaultOnError(zError.nullish(), () => {
    return;
  })
});
var zIdleStateUpdate = defaultOnErrorOptionalStringTag(preserveCustomPayload(z2.intersection(z2.union([
  z2.object({
    stopReason: z2.literal("end_turn")
  }),
  z2.object({
    stopReason: z2.literal("max_tokens")
  }),
  z2.object({
    stopReason: z2.literal("max_turn_requests")
  }),
  z2.object({
    stopReason: z2.literal("refusal")
  }),
  z2.object({
    stopReason: z2.literal("cancelled")
  }),
  zErrorStopReason.and(z2.object({
    stopReason: z2.literal("error")
  })),
  excludeKnownTags(z2.object({
    stopReason: z2.string()
  }), "stopReason", [
    "cancelled",
    "end_turn",
    "error",
    "max_tokens",
    "max_turn_requests",
    "refusal"
  ]),
  z2.object({
    stopReason: z2.null().optional()
  })
]), z2.object({
  usage: defaultOnError(zUsage.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  }),
  stopReason: defaultOnError(z2.string().nullish(), () => {
    return;
  })
})), "stopReason", [
  "cancelled",
  "end_turn",
  "error",
  "max_tokens",
  "max_turn_requests",
  "refusal"
]), "stopReason");
var zRequiresActionStateUpdate = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zUnknownStateUpdate = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zStateUpdate = preserveCustomPayload(z2.union([
  zRunningStateUpdate.and(z2.object({
    state: z2.literal("running")
  })),
  zIdleStateUpdate.and(z2.object({
    state: z2.literal("idle")
  })),
  zRequiresActionStateUpdate.and(z2.object({
    state: z2.literal("requires_action")
  })),
  zUnknownStateUpdate.and(z2.object({
    state: z2.literal("unknown")
  })),
  excludeKnownTags(z2.object({
    state: z2.string()
  }), "state", ["idle", "requires_action", "running", "unknown"])
]), "state", ["idle", "requires_action", "running", "unknown"]);
var zSubagentUpdate = z2.object({
  sessionId: zSessionId,
  title: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  description: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  capabilities: defaultOnError(zSubagentSessionCapabilities.nullish(), () => {
    return;
  }),
  state: defaultOnError(zStateUpdate.nullish(), () => {
    return;
  }),
  cwd: z2.string().nullish(),
  additionalDirectories: z2.array(z2.string()).nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionMessage = z2.object({
  messageId: zMessageId,
  senderSessionId: defaultOnError(zSessionId.nullish(), () => {
    return;
  }),
  recipientSessionId: defaultOnError(zSessionId.nullish(), () => {
    return;
  }),
  senderMessageId: defaultOnError(zMessageId.nullish(), () => {
    return;
  }),
  recipientMessageId: defaultOnError(zMessageId.nullish(), () => {
    return;
  }),
  content: defaultOnError(vecSkipError(zContentBlock).nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionMessageChunk = z2.object({
  messageId: zMessageId,
  content: zContentBlock,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionUpdate = z2.union([
  zContentChunk.and(z2.object({
    sessionUpdate: z2.literal("user_message_chunk")
  })),
  zContentChunk.and(z2.object({
    sessionUpdate: z2.literal("agent_message_chunk")
  })),
  zContentChunk.and(z2.object({
    sessionUpdate: z2.literal("agent_thought_chunk")
  })),
  zToolCall.and(z2.object({
    sessionUpdate: z2.literal("tool_call")
  })),
  zToolCallUpdate.and(z2.object({
    sessionUpdate: z2.literal("tool_call_update")
  })),
  zPlan.and(z2.object({
    sessionUpdate: z2.literal("plan")
  })),
  zPlanUpdate.and(z2.object({
    sessionUpdate: z2.literal("plan_update")
  })),
  zPlanRemoved.and(z2.object({
    sessionUpdate: z2.literal("plan_removed")
  })),
  zAvailableCommandsUpdate.and(z2.object({
    sessionUpdate: z2.literal("available_commands_update")
  })),
  zCurrentModeUpdate.and(z2.object({
    sessionUpdate: z2.literal("current_mode_update")
  })),
  zConfigOptionUpdate.and(z2.object({
    sessionUpdate: z2.literal("config_option_update")
  })),
  zSessionInfoUpdate.and(z2.object({
    sessionUpdate: z2.literal("session_info_update")
  })),
  zUsageUpdate.and(z2.object({
    sessionUpdate: z2.literal("usage_update")
  })),
  zNotice.and(z2.object({
    sessionUpdate: z2.literal("notice")
  })),
  zCompactionUpdate.and(z2.object({
    sessionUpdate: z2.literal("compaction_update")
  })),
  zCompactionSummaryChunk.and(z2.object({
    sessionUpdate: z2.literal("compaction_summary_chunk")
  })),
  zPromptSuggestionsUpdate.and(z2.object({
    sessionUpdate: z2.literal("prompt_suggestions_update")
  })),
  zCursorUpdate.and(z2.object({
    sessionUpdate: z2.literal("cursor_update")
  })),
  zSessionRewound.and(z2.object({
    sessionUpdate: z2.literal("session_rewound")
  })),
  zSubagentUpdate.and(z2.object({
    sessionUpdate: z2.literal("subagent_update")
  })),
  zSessionMessage.and(z2.object({
    sessionUpdate: z2.literal("session_message")
  })),
  zSessionMessageChunk.and(z2.object({
    sessionUpdate: z2.literal("session_message_chunk")
  }))
]);
var zSessionNotification = z2.object({
  sessionId: zSessionId,
  update: zSessionUpdate,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCompleteElicitationNotification = z2.object({
  elicitationId: zElicitationId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthStatusUpdateNotification = z2.object({
  state: zAuthState,
  accounts: defaultOnError(vecSkipError(zAuthAccount).optional(), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zQuotaStatusUpdateNotification = z2.object({
  pools: requiredDefaultOnError(vecSkipError(zQuotaPool), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zExtNotification = z2.unknown();
var zAgentNotification = z2.object({
  method: z2.string(),
  params: z2.union([
    zSessionNotification,
    zCompleteElicitationNotification,
    zAuthStatusUpdateNotification,
    zQuotaStatusUpdateNotification,
    zExtNotification
  ]).nullish()
});
var zFileSystemCapabilities = z2.object({
  readTextFile: defaultOnError(z2.boolean().optional().default(false), () => false),
  writeTextFile: defaultOnError(z2.boolean().optional().default(false), () => false),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCompactionCapabilities = z2.record(z2.string(), z2.unknown());
var zBooleanConfigOptionCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionConfigOptionsCapabilities = z2.object({
  boolean: defaultOnError(zBooleanConfigOptionCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zNoticeCapabilities = z2.record(z2.string(), z2.unknown());
var zPromptSuggestionsImageCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPromptSuggestionsAudioCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPromptSuggestionsEmbeddedContextCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPromptSuggestionsCapabilities = z2.object({
  image: defaultOnError(zPromptSuggestionsImageCapabilities.nullish(), () => {
    return;
  }),
  audio: defaultOnError(zPromptSuggestionsAudioCapabilities.nullish(), () => {
    return;
  }),
  embeddedContext: defaultOnError(zPromptSuggestionsEmbeddedContextCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionCursorsCapabilities = z2.record(z2.string(), z2.unknown());
var zSessionRewindCapabilities = z2.record(z2.string(), z2.unknown());
var zClientSessionCapabilities = z2.object({
  compaction: defaultOnError(zCompactionCapabilities.nullish(), () => {
    return;
  }),
  configOptions: defaultOnError(zSessionConfigOptionsCapabilities.nullish(), () => {
    return;
  }),
  notices: defaultOnError(zNoticeCapabilities.nullish(), () => {
    return;
  }),
  promptSuggestions: defaultOnError(zPromptSuggestionsCapabilities.nullish(), () => {
    return;
  }),
  cursors: defaultOnError(zSessionCursorsCapabilities.nullish(), () => {
    return;
  }),
  rewind: defaultOnError(zSessionRewindCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSubagentCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zPlanCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthCapabilities = z2.object({
  terminal: defaultOnError(z2.boolean().optional().default(false), () => false),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zElicitationFormCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zElicitationUrlCapabilities = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zElicitationCapabilities = z2.object({
  form: defaultOnError(zElicitationFormCapabilities.nullish(), () => {
    return;
  }),
  url: defaultOnError(zElicitationUrlCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zClientCapabilities = z2.object({
  fs: defaultOnError(zFileSystemCapabilities.optional().default({ readTextFile: false, writeTextFile: false }), () => ({ readTextFile: false, writeTextFile: false })),
  terminal: defaultOnError(z2.boolean().optional().default(false), () => false),
  session: defaultOnError(zClientSessionCapabilities.nullish(), () => {
    return;
  }),
  subagents: defaultOnError(zSubagentCapabilities.nullish(), () => {
    return;
  }),
  plan: defaultOnError(zPlanCapabilities.nullish(), () => {
    return;
  }),
  auth: defaultOnError(zAuthCapabilities.optional().default({ terminal: false }), () => ({ terminal: false })),
  elicitation: defaultOnError(zElicitationCapabilities.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zInitializeRequest = z2.object({
  protocolVersion: zProtocolVersion,
  clientCapabilities: defaultOnError(zClientCapabilities.optional().default({
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    auth: { terminal: false }
  }), () => ({
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    auth: { terminal: false }
  })),
  clientInfo: defaultOnError(zImplementation.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthenticateRequest = z2.object({
  methodId: zAuthMethodId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zListProvidersRequest = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetProviderRequest = z2.object({
  providerId: zProviderId,
  apiType: zLlmProtocol,
  baseUrl: z2.string(),
  headers: z2.record(z2.string(), z2.string()).optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zDisableProviderRequest = z2.object({
  providerId: zProviderId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zLogoutRequest = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zAuthStatusRequest = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zQuotaStatusRequest = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zHttpHeader = z2.object({
  name: z2.string(),
  value: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMcpServerHttp = z2.object({
  name: z2.string(),
  url: z2.string(),
  headers: defaultOnNull(z2.array(zHttpHeader), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMcpServerSse = z2.object({
  name: z2.string(),
  url: z2.string(),
  headers: defaultOnNull(z2.array(zHttpHeader), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMcpServerAcp = z2.object({
  name: z2.string(),
  serverId: zMcpServerAcpId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMcpServerStdio = z2.object({
  name: z2.string(),
  command: z2.string(),
  args: defaultOnNull(z2.array(z2.string()), () => []),
  env: defaultOnNull(z2.array(zEnvVariable), () => []),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMcpServer = z2.union([
  zMcpServerHttp.and(z2.object({
    type: z2.literal("http")
  })),
  zMcpServerSse.and(z2.object({
    type: z2.literal("sse")
  })),
  zMcpServerAcp.and(z2.object({
    type: z2.literal("acp")
  })),
  untaggedFallback(zMcpServerStdio, "type", { allowed: ["stdio"] })
]);
var zSystemPromptMode = z2.union([
  z2.literal("append"),
  z2.literal("override"),
  z2.string()
]);
var zSystemPrompt = z2.object({
  mode: zSystemPromptMode,
  content: z2.array(zContentBlock),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zInitialSessionConfigOption = z2.intersection(z2.union([
  z2.object({
    type: z2.literal("boolean"),
    value: z2.boolean()
  }),
  untaggedFallback(z2.object({
    value: zSessionConfigValueId
  }), "type", { reserved: ["boolean"] })
]), z2.object({
  configId: zSessionConfigId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
}));
var zNewSessionRequest = z2.object({
  cwd: z2.string(),
  additionalDirectories: defaultOnNull(z2.array(z2.string()), () => []).optional(),
  mcpServers: defaultOnNull(z2.array(zMcpServer), () => []),
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(z2.array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zLoadSessionRequest = z2.object({
  mcpServers: defaultOnNull(z2.array(zMcpServer), () => []),
  cwd: z2.string(),
  additionalDirectories: defaultOnNull(z2.array(z2.string()), () => []).optional(),
  sessionId: zSessionId,
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(z2.array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionArchiveFilter = z2.union([
  z2.literal("exclude"),
  z2.literal("include"),
  z2.literal("only"),
  z2.string()
]);
var zListSessionsRequest = z2.object({
  cwd: z2.string().nullish(),
  cursor: z2.string().nullish(),
  archived: zSessionArchiveFilter.nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zDeleteSessionRequest = z2.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zForkSessionRequest = z2.object({
  sessionId: zSessionId,
  cursorId: zCursorId.nullish(),
  cwd: z2.string(),
  additionalDirectories: defaultOnNull(z2.array(z2.string()), () => []).optional(),
  mcpServers: defaultOnNull(z2.array(zMcpServer), () => []).optional(),
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(z2.array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zRewindSessionRequest = z2.object({
  sessionId: zSessionId,
  cursorId: zCursorId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zArchiveSessionRequest = z2.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zUnarchiveSessionRequest = z2.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionStatusRequest = z2.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSessionOptionsRequest = z2.object({
  cwd: z2.string(),
  additionalDirectories: defaultOnNull(z2.array(z2.string()), () => []).optional(),
  sessionId: zSessionId.nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetSessionTitleRequest = z2.object({
  sessionId: zSessionId,
  title: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zResumeSessionRequest = z2.object({
  sessionId: zSessionId,
  cwd: z2.string(),
  additionalDirectories: defaultOnNull(z2.array(z2.string()), () => []).optional(),
  mcpServers: defaultOnNull(z2.array(zMcpServer), () => []).optional(),
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(z2.array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCloseSessionRequest = z2.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetSessionModeRequest = z2.object({
  sessionId: zSessionId,
  modeId: zSessionModeId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSetSessionConfigOptionRequest = z2.intersection(z2.union([
  z2.object({
    type: z2.literal("boolean"),
    value: z2.boolean()
  }),
  untaggedFallback(z2.object({
    value: zSessionConfigValueId
  }), "type", { reserved: ["boolean"] })
]), z2.object({
  sessionId: zSessionId,
  configId: zSessionConfigId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
}));
var zPromptRequest = z2.object({
  sessionId: zSessionId,
  prompt: z2.array(zContentBlock),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zClientRequest = z2.object({
  id: zRequestId,
  method: z2.string(),
  params: z2.union([
    zInitializeRequest,
    zAuthenticateRequest,
    zListProvidersRequest,
    zSetProviderRequest,
    zDisableProviderRequest,
    zLogoutRequest,
    zAuthStatusRequest,
    zQuotaStatusRequest,
    zNewSessionRequest,
    zLoadSessionRequest,
    zListSessionsRequest,
    zDeleteSessionRequest,
    zForkSessionRequest,
    zRewindSessionRequest,
    zArchiveSessionRequest,
    zUnarchiveSessionRequest,
    zSessionStatusRequest,
    zSessionOptionsRequest,
    zSetSessionTitleRequest,
    zResumeSessionRequest,
    zCloseSessionRequest,
    zSetSessionModeRequest,
    zSetSessionConfigOptionRequest,
    zPromptRequest,
    zExtRequest
  ]).nullish()
});
var zWriteTextFileResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zReadTextFileResponse = z2.object({
  content: z2.string(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zSelectedPermissionOutcome = z2.object({
  optionId: zPermissionOptionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zRequestPermissionOutcome = z2.union([
  z2.object({
    outcome: z2.literal("cancelled")
  }),
  zSelectedPermissionOutcome.and(z2.object({
    outcome: z2.literal("selected")
  }))
]);
var zRequestPermissionResponse = z2.object({
  outcome: zRequestPermissionOutcome,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zCreateTerminalResponse = z2.object({
  terminalId: zTerminalId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zTerminalExitStatus = z2.object({
  exitCode: defaultOnError(z2.int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(), () => {
    return;
  }),
  signal: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zTerminalOutputResponse = z2.object({
  output: z2.string(),
  truncated: z2.boolean(),
  exitStatus: defaultOnError(zTerminalExitStatus.nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zReleaseTerminalResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zWaitForTerminalExitResponse = z2.object({
  exitCode: defaultOnError(z2.int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(), () => {
    return;
  }),
  signal: defaultOnError(z2.string().nullish(), () => {
    return;
  }),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zKillTerminalResponse = z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zElicitationContentValue = z2.union([
  z2.string(),
  wideInt(),
  z2.number(),
  z2.boolean(),
  z2.array(z2.string())
]);
var zElicitationAcceptAction = z2.object({
  content: z2.record(z2.string(), zElicitationContentValue).nullish()
});
var zCreateElicitationResponse = preserveCustomPayload(z2.intersection(z2.union([
  zElicitationAcceptAction.and(z2.object({
    action: z2.literal("accept")
  })),
  z2.object({
    action: z2.literal("decline")
  }),
  z2.object({
    action: z2.literal("cancel")
  }),
  excludeKnownTags(z2.object({
    action: z2.string()
  }), "action", ["accept", "cancel", "decline"])
]), z2.object({
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
})), "action", ["accept", "cancel", "decline"]);
var zMcpError = z2.looseObject({
  code: z2.int().min(-2147483648, {
    error: "Invalid value: Expected int32 to be >= -2147483648"
  }).max(2147483647, {
    error: "Invalid value: Expected int32 to be <= 2147483647"
  }),
  message: z2.string(),
  data: z2.unknown().optional()
});
var zMessageMcpResponse = z2.union([
  z2.object({
    result: z2.unknown(),
    _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
      return;
    })
  }),
  z2.object({
    error: zMcpError,
    _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
      return;
    })
  })
]);
var zClientResponse = z2.union([
  z2.object({
    id: zRequestId,
    result: z2.union([
      zWriteTextFileResponse,
      zReadTextFileResponse,
      zRequestPermissionResponse,
      zCreateTerminalResponse,
      zTerminalOutputResponse,
      zReleaseTerminalResponse,
      zWaitForTerminalExitResponse,
      zKillTerminalResponse,
      zCreateElicitationResponse,
      zMessageMcpResponse,
      zExtResponse
    ])
  }),
  z2.object({
    id: zRequestId,
    error: zError
  })
]);
var zCancelNotification = z2.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zMessageMcpNotification = z2.object({
  serverId: zMcpServerAcpId,
  requestId: zMcpRequestId,
  method: z2.string(),
  params: z2.record(z2.string(), z2.unknown()).nullish(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zClientNotification = z2.object({
  method: z2.string(),
  params: z2.union([zCancelNotification, zMessageMcpNotification, zExtNotification]).nullish()
});
var zCancelRequestNotification = z2.object({
  requestId: zRequestId,
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zInitializeProxyRequest = zInitializeRequest;
var zProxySuccessorRequest = z2.object({
  method: z2.string(),
  params: z2.unknown().optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zProxyRequest = z2.object({
  id: zRequestId,
  method: z2.string(),
  params: z2.union([zInitializeProxyRequest, zProxySuccessorRequest]).nullish()
});
var zInitializeProxyResponse = zInitializeResponse;
var zProxySuccessorResponse = z2.unknown();
var zProxyResponse = z2.union([
  z2.object({
    id: zRequestId,
    result: z2.union([zInitializeProxyResponse, zProxySuccessorResponse])
  }),
  z2.object({
    id: zRequestId,
    error: zError
  })
]);
var zProxySuccessorNotification = z2.object({
  method: z2.string(),
  params: z2.unknown().optional(),
  _meta: defaultOnError(z2.record(z2.string(), z2.unknown()).nullish(), () => {
    return;
  })
});
var zProxyNotification = z2.object({
  method: z2.string(),
  params: zProxySuccessorNotification.nullish()
});

// node_modules/@agentclientprotocol/sdk/dist/core/app-handlers.js
function parseParams(parser, params) {
  if (!parser) {
    return params;
  }
  if (typeof parser === "function") {
    return parser(params);
  }
  return parser.parse(params);
}
function sharedParamsParser(parser) {
  const results = new WeakMap;
  return {
    parseAndShare(params) {
      const result = parser.parse(params);
      results.set(params, result);
      return result;
    },
    parse(params) {
      return results.get(params) ?? parser.parse(params);
    }
  };
}
function registerAppRequest(builder, spec, context, handler, serializeResponse, lifecycle) {
  const handle = async (params, responder, cx, method) => {
    try {
      const response = await handler(context(params, cx, responder.signal, responder.id, method));
      const sentResponse = serializeResponse ? serializeResponse(response) : response;
      lifecycle?.beforeResponse(params, sentResponse, cx);
      await responder.respond(sentResponse);
    } catch (error) {
      lifecycle?.onError(cx, error);
      throw error;
    }
  };
  if (spec.method === "*") {
    builder.withFallbackHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "request")
          return Handled.no(message);
        await handle(message.params, message.responder, cx, message.method);
        return Handled.yes();
      }
    });
  } else {
    builder.onReceiveRequest(spec.method, (params) => parseParams(spec.params, params), (params, responder, cx) => handle(params, responder, cx, spec.method));
  }
}
function registerAppNotification(builder, spec, context, handler) {
  if (spec.method === "*") {
    builder.withFallbackHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "notification")
          return Handled.no(message);
        await handler(context(message.params, cx, cx.signal, message.method));
        return Handled.yes();
      }
    });
  } else {
    builder.onReceiveNotification(spec.method, (params) => parseParams(spec.params, params), (params, cx) => handler(context(params, cx, cx.signal, spec.method)));
  }
}

// node_modules/@agentclientprotocol/sdk/dist/core/connection-access.js
var connectionContextOf = Symbol("connectionContextOf");
function connectionOf(context) {
  return context[connectionContextOf]();
}

// node_modules/@agentclientprotocol/sdk/dist/v1/bindings.js
var initializedConnections = new WeakSet;
function agentInitializationGate(enabled) {
  return {
    handleMessage(message, cx) {
      if (message.kind !== "request" || !enabled() || initializedConnections.has(cx)) {
        return Handled.no(message);
      }
      if (message.method !== AGENT_METHODS.initialize) {
        return message.responder.respondWithError(RequestError.invalidRequest(undefined, `ACP connection must be initialized before '${message.method}'`)).then(() => Handled.yes());
      }
      const { responder } = message;
      return Handled.no({
        ...message,
        responder: new RequestResponder(responder.id, (result) => {
          if ("result" in result) {
            initializedConnections.add(cx);
          }
          return responder.respondWithResult(result);
        }, responder.signal)
      });
    },
    describe: () => "agent-initialization"
  };
}
function emptyObjectResponse(response) {
  return response ?? {};
}
function isStream(value) {
  return typeof value === "object" && value !== null && "readable" in value && "writable" in value;
}
function memoryStreamPair() {
  const leftToRight = new TransformStream;
  const rightToLeft = new TransformStream;
  return [
    {
      readable: rightToLeft.readable,
      writable: leftToRight.writable
    },
    {
      readable: leftToRight.readable,
      writable: rightToLeft.writable
    }
  ];
}
var startActiveSession = Symbol("startActiveSession");

class AcpContext {
  cx;
  currentRequestId;
  constructor(cx, currentRequestId) {
    this.cx = cx;
    this.currentRequestId = currentRequestId;
  }
  get requestId() {
    return this.currentRequestId;
  }
  get connectionContext() {
    return this.cx;
  }
  [connectionContextOf]() {
    return this.cx;
  }
  sendRequest(method, params, mapResponse, options) {
    return this.cx.sendRequest(method, params, mapResponse, options);
  }
  sendNotification(method, params) {
    return this.cx.sendNotification(method, params);
  }
  addDynamicHandler(handler) {
    return this.cx.addDynamicHandler(handler);
  }
}

class AgentContext extends AcpContext {
  constructor(cx, requestId) {
    super(cx, requestId);
  }
  static create(cx, requestId) {
    return new AgentContext(cx, requestId);
  }
  async createTerminal(params, options) {
    const response = await this.request(CLIENT_METHODS.terminal_create, params, options);
    return TerminalHandle.create(response.terminalId, params.sessionId, this.connectionContext);
  }
  request(method, params, options) {
    const spec = clientRequestSpecsByMethod[method];
    return this.sendRequest(method, params, spec?.mapResponse, options);
  }
  notify(method, params) {
    return this.sendNotification(method, params);
  }
}

class ClientContext extends AcpContext {
  constructor(cx, requestId) {
    super(cx, requestId);
  }
  static create(cx, requestId) {
    return new ClientContext(cx, requestId);
  }
  [startActiveSession](params, options) {
    return this.sendRequest(AGENT_METHODS.session_new, params, (response) => this.attachSession(response), options);
  }
  buildSession(cwdOrRequest) {
    if (typeof cwdOrRequest === "string") {
      return SessionBuilder.create(this, {
        cwd: cwdOrRequest,
        mcpServers: []
      });
    }
    return SessionBuilder.create(this, cwdOrRequest);
  }
  attachSession(response) {
    const updates = new AsyncQueue;
    const closeSignal = this.connectionContext.signal;
    const failUpdatesOnClose = () => {
      updates.fail(closeSignal.reason ?? new Error("ACP connection closed"));
    };
    if (closeSignal.aborted) {
      failUpdatesOnClose();
    } else {
      closeSignal.addEventListener("abort", failUpdatesOnClose);
    }
    const sessionRegistration = sessionUpdateRouter(this.connectionContext).attach(response, updates);
    const closeRegistration = new HandlerRegistration(() => {
      closeSignal.removeEventListener("abort", failUpdatesOnClose);
    });
    return ActiveSession.create(this, response, updates, [
      sessionRegistration,
      closeRegistration
    ]);
  }
  request(method, params, options) {
    const spec = agentRequestSpecsByMethod[method];
    return treatSessionNotFoundAsSuccess(method, this.sendRequest(method, params, spec?.mapResponse, options), () => spec?.mapResponse ? spec.mapResponse({}) : {});
  }
  notify(method, params) {
    return this.sendNotification(method, params);
  }
}

class AcpConnectionHandle {
  connection;
  constructor(connection) {
    this.connection = connection;
  }
  get signal() {
    return this.connection.signal;
  }
  get closed() {
    return this.connection.closed;
  }
  close(error) {
    this.connection.close(error);
  }
}

class AgentConnectionHandle extends AcpConnectionHandle {
  connectHandlers;
  client;
  didStartConnectHandlers = false;
  constructor(connection, connectHandlers = []) {
    super(connection);
    this.connectHandlers = connectHandlers;
    this.client = AgentContext.create(connection.getContext());
  }
  startConnectHandlers() {
    if (this.didStartConnectHandlers) {
      return;
    }
    this.didStartConnectHandlers = true;
    runConnectHandlers(this, this.connectHandlers);
  }
}

class ClientConnectionHandle extends AcpConnectionHandle {
  connectHandlers;
  agent;
  didStartConnectHandlers = false;
  constructor(connection, connectHandlers = []) {
    super(connection);
    this.connectHandlers = connectHandlers;
    this.agent = ClientContext.create(connection.getContext());
  }
  startConnectHandlers() {
    if (this.didStartConnectHandlers) {
      return;
    }
    this.didStartConnectHandlers = true;
    runConnectHandlers(this, this.connectHandlers);
  }
}
function agentConnection(connection, connectHandlers = []) {
  return new AgentConnectionHandle(connection, connectHandlers);
}
function clientConnection(connection, connectHandlers = []) {
  return new ClientConnectionHandle(connection, connectHandlers);
}

class AsyncQueue {
  values = [];
  waiters = [];
  failed = false;
  failure;
  enqueue(value) {
    if (this.failed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(value);
    } else {
      this.values.push({ kind: "value", value });
    }
  }
  reject(error) {
    if (this.failed) {
      return;
    }
    if (this.waiters.length > 0) {
      for (const waiter of this.waiters.splice(0)) {
        waiter.reject(error);
      }
      return;
    }
    this.values.push({ kind: "error", error });
  }
  clearErrors() {
    this.values = this.values.filter((entry) => entry.kind === "value");
  }
  fail(error) {
    if (this.failed) {
      return;
    }
    this.failed = true;
    this.failure = error;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(error);
    }
  }
  next() {
    if (this.values.length > 0) {
      const entry = this.values.shift();
      if (entry.kind === "error") {
        return Promise.reject(entry.error);
      }
      return Promise.resolve(entry.value);
    }
    if (this.failed) {
      return Promise.reject(this.failure);
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }
}
function cloneNewSessionRequest(request) {
  return {
    ...request,
    additionalDirectories: request.additionalDirectories ? [...request.additionalDirectories] : undefined,
    mcpServers: [...request.mcpServers]
  };
}

class SessionBuilder {
  cx;
  request;
  constructor(cx, request) {
    this.cx = cx;
    this.request = cloneNewSessionRequest(request);
  }
  static create(cx, request) {
    return new SessionBuilder(cx, request);
  }
  toRequest() {
    return cloneNewSessionRequest(this.request);
  }
  withAdditionalDirectories(additionalDirectories) {
    this.request = {
      ...this.request,
      additionalDirectories: [...additionalDirectories]
    };
    return this;
  }
  withMcpServer(mcpServer) {
    this.request = {
      ...this.request,
      mcpServers: [...this.request.mcpServers, mcpServer]
    };
    return this;
  }
  async start(options) {
    return this.cx[startActiveSession](this.toRequest(), options);
  }
  async withSession(op) {
    const session = await this.start();
    try {
      return await op(session);
    } finally {
      session.dispose();
    }
  }
}

class ActiveSession {
  cx;
  sessionResponse;
  updates;
  registrations;
  constructor(cx, sessionResponse, updates, registrations) {
    this.cx = cx;
    this.sessionResponse = sessionResponse;
    this.updates = updates;
    this.registrations = registrations;
  }
  static create(cx, sessionResponse, updates, registrations) {
    return new ActiveSession(cx, sessionResponse, updates, registrations);
  }
  get sessionId() {
    return this.sessionResponse.sessionId;
  }
  get modes() {
    return this.sessionResponse.modes;
  }
  get meta() {
    return this.sessionResponse._meta;
  }
  get newSessionResponse() {
    return this.sessionResponse;
  }
  prompt(prompt, options) {
    this.updates.clearErrors();
    const response = this.cx.request(AGENT_METHODS.session_prompt, {
      sessionId: this.sessionId,
      prompt: this.promptBlocks(prompt)
    }, options);
    response.then((value) => {
      this.updates.enqueue({
        kind: "stop",
        response: value,
        stopReason: value.stopReason
      });
    }, (error) => {
      this.updates.reject(error);
    });
    return response;
  }
  nextUpdate() {
    return this.updates.next();
  }
  async readText() {
    let output = "";
    for (;; ) {
      const message = await this.nextUpdate();
      if (message.kind === "stop") {
        return output;
      }
      const { update } = message;
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
        output += update.content.text;
      }
    }
  }
  dispose() {
    for (const registration of this.registrations.splice(0)) {
      registration.dispose();
    }
    this.updates.fail(new Error("Active session disposed"));
  }
  [Symbol.dispose]() {
    this.dispose();
  }
  promptBlocks(prompt) {
    if (typeof prompt === "string") {
      return [{ type: "text", text: prompt }];
    }
    if (Array.isArray(prompt)) {
      return prompt;
    }
    return [prompt];
  }
}
function requestSpec(method, params, mapResponse) {
  return {
    method,
    params: (value) => parseParams(params, value ?? {}),
    mapResponse
  };
}
function notificationSpec(method, params) {
  return { method, params };
}
function specsByMethod(specs) {
  const byMethod = {};
  for (const spec of Object.values(specs)) {
    byMethod[spec.method] = spec;
  }
  return byMethod;
}
var agentRequestSpecs = {
  initialize: requestSpec(AGENT_METHODS.initialize, zInitializeRequest),
  newSession: requestSpec(AGENT_METHODS.session_new, zNewSessionRequest),
  loadSession: requestSpec(AGENT_METHODS.session_load, zLoadSessionRequest, emptyObjectResponse),
  unstable_forkSession: requestSpec(AGENT_METHODS.session_fork, zForkSessionRequest),
  unstable_rewindSession: requestSpec(AGENT_METHODS.session_rewind, zRewindSessionRequest, emptyObjectResponse),
  listSessions: requestSpec(AGENT_METHODS.session_list, zListSessionsRequest),
  deleteSession: requestSpec(AGENT_METHODS.session_delete, zDeleteSessionRequest, emptyObjectResponse),
  unstable_archiveSession: requestSpec(AGENT_METHODS.session_archive, zArchiveSessionRequest, emptyObjectResponse),
  unstable_unarchiveSession: requestSpec(AGENT_METHODS.session_unarchive, zUnarchiveSessionRequest, emptyObjectResponse),
  unstable_sessionStatus: requestSpec(AGENT_METHODS.session_status, zSessionStatusRequest),
  unstable_sessionOptions: requestSpec(AGENT_METHODS.session_options, zSessionOptionsRequest),
  setSessionTitle: requestSpec(AGENT_METHODS.session_set_title, zSetSessionTitleRequest),
  resumeSession: requestSpec(AGENT_METHODS.session_resume, zResumeSessionRequest),
  closeSession: requestSpec(AGENT_METHODS.session_close, zCloseSessionRequest, emptyObjectResponse),
  setSessionMode: requestSpec(AGENT_METHODS.session_set_mode, zSetSessionModeRequest, emptyObjectResponse),
  setSessionConfigOption: requestSpec(AGENT_METHODS.session_set_config_option, zSetSessionConfigOptionRequest),
  authenticate: requestSpec(AGENT_METHODS.authenticate, zAuthenticateRequest, emptyObjectResponse),
  unstable_listProviders: requestSpec(AGENT_METHODS.providers_list, zListProvidersRequest),
  unstable_setProvider: requestSpec(AGENT_METHODS.providers_set, zSetProviderRequest, emptyObjectResponse),
  unstable_disableProvider: requestSpec(AGENT_METHODS.providers_disable, zDisableProviderRequest, emptyObjectResponse),
  logout: requestSpec(AGENT_METHODS.logout, zLogoutRequest, emptyObjectResponse),
  authStatus: requestSpec(AGENT_METHODS.auth_status, zAuthStatusRequest, (response) => zAuthStatusResponse.parse(response)),
  unstable_quotaStatus: requestSpec(AGENT_METHODS.quota_status, zQuotaStatusRequest, (response) => zQuotaStatusResponse.parse(response)),
  prompt: requestSpec(AGENT_METHODS.session_prompt, zPromptRequest)
};
var agentNotificationSpecs = {
  cancel: notificationSpec(AGENT_METHODS.session_cancel, zCancelNotification),
  unstable_messageMcp: notificationSpec(AGENT_METHODS.mcp_message, zMessageMcpNotification)
};
var clientRequestSpecs = {
  requestPermission: requestSpec(CLIENT_METHODS.session_request_permission, zRequestPermissionRequest),
  writeTextFile: requestSpec(CLIENT_METHODS.fs_write_text_file, zWriteTextFileRequest, emptyObjectResponse),
  readTextFile: requestSpec(CLIENT_METHODS.fs_read_text_file, zReadTextFileRequest),
  createTerminal: requestSpec(CLIENT_METHODS.terminal_create, zCreateTerminalRequest),
  terminalOutput: requestSpec(CLIENT_METHODS.terminal_output, zTerminalOutputRequest),
  releaseTerminal: requestSpec(CLIENT_METHODS.terminal_release, zReleaseTerminalRequest, emptyObjectResponse),
  waitForTerminalExit: requestSpec(CLIENT_METHODS.terminal_wait_for_exit, zWaitForTerminalExitRequest),
  killTerminal: requestSpec(CLIENT_METHODS.terminal_kill, zKillTerminalRequest, emptyObjectResponse),
  createElicitation: requestSpec(CLIENT_METHODS.elicitation_create, zCreateElicitationRequest),
  unstable_messageMcp: requestSpec(CLIENT_METHODS.mcp_message, zMessageMcpRequest)
};
var sessionUpdateParser = sharedParamsParser(zSessionNotification);
var clientNotificationSpecs = {
  sessionUpdate: notificationSpec(CLIENT_METHODS.session_update, sessionUpdateParser),
  completeElicitation: notificationSpec(CLIENT_METHODS.elicitation_complete, zCompleteElicitationNotification),
  authStatusUpdate: notificationSpec(CLIENT_METHODS.auth_status_update, zAuthStatusUpdateNotification),
  unstable_quotaStatusUpdate: notificationSpec(CLIENT_METHODS.quota_status_update, zQuotaStatusUpdateNotification)
};
var agentRequestSpecsByMethod = specsByMethod(agentRequestSpecs);
var agentNotificationSpecsByMethod = specsByMethod(agentNotificationSpecs);
var clientRequestSpecsByMethod = specsByMethod(clientRequestSpecs);
var clientNotificationSpecsByMethod = specsByMethod(clientNotificationSpecs);
function agentRequestContext(params, client, signal, requestId, method) {
  return {
    method,
    params,
    requestId,
    signal,
    client
  };
}
function agentNotificationContext(params, client, signal, method) {
  return {
    method,
    params,
    signal,
    client
  };
}
function clientRequestContext(params, agent, signal, requestId, method) {
  return {
    method,
    params,
    requestId,
    signal,
    agent
  };
}
function clientNotificationContext(params, agent, signal, method) {
  return {
    method,
    params,
    signal,
    agent
  };
}

class SessionUpdateRouter {
  activeSessions = new Map;
  handleMessage(message) {
    if (message.kind !== "notification" || message.method !== CLIENT_METHODS.session_update) {
      return Handled.no(message);
    }
    const notification = sessionUpdateParser.parseAndShare(message.params);
    const update = {
      kind: "session_update",
      notification,
      update: notification.update
    };
    const activeSessions = this.activeSessions.get(notification.sessionId);
    if (activeSessions && activeSessions.size > 0) {
      for (const session of activeSessions) {
        session.enqueue(update);
      }
    }
    return Handled.no(message);
  }
  attach(response, updates) {
    const sessions = this.activeSessions.get(response.sessionId) ?? new Set;
    sessions.add(updates);
    this.activeSessions.set(response.sessionId, sessions);
    return new HandlerRegistration(() => {
      sessions.delete(updates);
      if (sessions.size === 0) {
        this.activeSessions.delete(response.sessionId);
      }
    });
  }
}
var sessionUpdateRouters = new WeakMap;
function sessionUpdateRouter(cx) {
  let router = sessionUpdateRouters.get(cx);
  if (!router) {
    router = new SessionUpdateRouter;
    sessionUpdateRouters.set(cx, router);
  }
  return router;
}
function runConnectHandlers(connection, handlers) {
  for (const handler of handlers) {
    let result;
    try {
      result = handler(connection);
    } catch (error) {
      connection.close(error);
      throw error;
    }
    Promise.resolve(result).catch((error) => {
      connection.close(error);
    });
  }
}
var appBuilder = Symbol("appBuilder");
var runAgentConnectHandlers = Symbol("runAgentConnectHandlers");
var runClientConnectHandlers = Symbol("runClientConnectHandlers");
function agent(options) {
  return new AgentApp(options);
}

class AgentApp {
  builder = Connection.builder();
  connectHandlers = [];
  fallbackKinds = new Set;
  hasInitializeHandler = false;
  constructor(options = {}) {
    this.builder.withHandler(agentInitializationGate(() => this.hasInitializeHandler));
    if (options.name) {
      this.builder.name(options.name);
    }
  }
  [appBuilder]() {
    return this.builder;
  }
  [runAgentConnectHandlers](connection) {
    runConnectHandlers(connection, this.connectHandlers);
  }
  connect(target, options = {}) {
    return this.connectConnection(target, options).connection;
  }
  connectWith(target, op) {
    const { rawConnection, connection } = this.connectConnection(target);
    return rawConnection.runUntil(() => op(connection.client));
  }
  onConnect(handler) {
    this.connectHandlers.push(handler);
    return this;
  }
  onRequest(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("request"))
        throw new Error("A request fallback is already registered.");
      this.fallbackKinds.add("request");
      return this.request({ method }, handlerOrParams);
    }
    if (handler) {
      return this.request({ method, params: handlerOrParams }, handler);
    }
    const spec = agentRequestSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP request method '${method}'. Pass a params parser for custom methods.`);
    }
    if (method === AGENT_METHODS.initialize) {
      this.hasInitializeHandler = true;
    }
    return this.request(spec, handlerOrParams);
  }
  onNotification(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("notification"))
        throw new Error("A notification fallback is already registered.");
      this.fallbackKinds.add("notification");
      return this.notification({ method }, handlerOrParams);
    }
    if (handler) {
      return this.notification({ method, params: handlerOrParams }, handler);
    }
    const spec = agentNotificationSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP notification method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.notification(spec, handlerOrParams);
  }
  request(spec, handler) {
    registerAppRequest(this.builder, spec, (params, cx, signal, requestId, method) => agentRequestContext(params, AgentContext.create(cx, requestId), signal, requestId, method), handler, spec.mapResponse);
    return this;
  }
  notification(spec, handler) {
    registerAppNotification(this.builder, spec, (params, cx, signal, method) => agentNotificationContext(params, AgentContext.create(cx), signal, method), handler);
    return this;
  }
  connectConnection(target, options = {}) {
    if (isStream(target)) {
      const state = this.openStreamConnection(target);
      if (!options.deferConnectHandlers) {
        this[runAgentConnectHandlers](state.connection);
      }
      return state;
    }
    const [thisStream, peerStream] = memoryStreamPair();
    const peerRawConnection = target[appBuilder]().connect(peerStream);
    const peerConnection = clientConnection(peerRawConnection);
    const state = this.openStreamConnection(thisStream);
    state.rawConnection.closed.then(() => peerRawConnection.closeFromPeer());
    peerRawConnection.closed.then(() => state.rawConnection.closeFromPeer());
    try {
      target[runClientConnectHandlers](peerConnection);
      this[runAgentConnectHandlers](state.connection);
    } catch (error) {
      peerConnection.close(error);
      state.connection.close(error);
      throw error;
    }
    return state;
  }
  openStreamConnection(stream) {
    const rawConnection = this.builder.connect(stream);
    return {
      rawConnection,
      connection: agentConnection(rawConnection, this.connectHandlers)
    };
  }
}
function client(options) {
  return new ClientApp(options);
}

class ClientApp {
  builder = Connection.builder();
  connectHandlers = [];
  fallbackKinds = new Set;
  constructor(options = {}) {
    if (options.name) {
      this.builder.name(options.name);
    }
    this.builder.withHandler({
      handleMessage: (message, cx) => sessionUpdateRouter(cx).handleMessage(message),
      describe: () => "client-session-update-router"
    });
  }
  [appBuilder]() {
    return this.builder;
  }
  [runClientConnectHandlers](connection) {
    runConnectHandlers(connection, this.connectHandlers);
  }
  connect(target) {
    return this.connectConnection(target).connection;
  }
  connectWith(target, op) {
    const { rawConnection, connection } = this.connectConnection(target);
    return rawConnection.runUntil(() => op(connection.agent));
  }
  onConnect(handler) {
    this.connectHandlers.push(handler);
    return this;
  }
  onRequest(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("request"))
        throw new Error("A request fallback is already registered.");
      this.fallbackKinds.add("request");
      return this.request({ method }, handlerOrParams);
    }
    if (handler) {
      return this.request({ method, params: handlerOrParams }, handler);
    }
    const spec = clientRequestSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP request method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.request(spec, handlerOrParams);
  }
  onNotification(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("notification"))
        throw new Error("A notification fallback is already registered.");
      this.fallbackKinds.add("notification");
      return this.notification({ method }, handlerOrParams);
    }
    if (handler) {
      return this.notification({ method, params: handlerOrParams }, handler);
    }
    const spec = clientNotificationSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP notification method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.notification(spec, handlerOrParams);
  }
  request(spec, handler) {
    registerAppRequest(this.builder, spec, (params, cx, signal, requestId, method) => clientRequestContext(params, ClientContext.create(cx, requestId), signal, requestId, method), handler, spec.mapResponse);
    return this;
  }
  notification(spec, handler) {
    registerAppNotification(this.builder, spec, (params, cx, signal, method) => clientNotificationContext(params, ClientContext.create(cx), signal, method), handler);
    return this;
  }
  connectConnection(target) {
    if (isStream(target)) {
      const state = this.openStreamConnection(target);
      this[runClientConnectHandlers](state.connection);
      return state;
    }
    const [thisStream, peerStream] = memoryStreamPair();
    const peerRawConnection = target[appBuilder]().connect(peerStream);
    const peerConnection = agentConnection(peerRawConnection);
    const state = this.openStreamConnection(thisStream);
    state.rawConnection.closed.then(() => peerRawConnection.closeFromPeer());
    peerRawConnection.closed.then(() => state.rawConnection.closeFromPeer());
    try {
      target[runAgentConnectHandlers](peerConnection);
      this[runClientConnectHandlers](state.connection);
    } catch (error) {
      peerConnection.close(error);
      state.connection.close(error);
      throw error;
    }
    return state;
  }
  openStreamConnection(stream) {
    const rawConnection = this.builder.connect(stream);
    return {
      rawConnection,
      connection: clientConnection(rawConnection, this.connectHandlers)
    };
  }
}

class TerminalHandle {
  id;
  sessionId;
  connection;
  constructor(id, sessionId, conn) {
    this.id = id;
    this.sessionId = sessionId;
    this.connection = conn;
  }
  static create(id, sessionId, conn) {
    return new TerminalHandle(id, sessionId, conn);
  }
  currentOutput() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_output, {
      sessionId: this.sessionId,
      terminalId: this.id
    });
  }
  waitForExit() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_wait_for_exit, {
      sessionId: this.sessionId,
      terminalId: this.id
    });
  }
  kill() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_kill, {
      sessionId: this.sessionId,
      terminalId: this.id
    }, emptyObjectResponse);
  }
  release() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_release, {
      sessionId: this.sessionId,
      terminalId: this.id
    }, emptyObjectResponse);
  }
  async[Symbol.asyncDispose]() {
    await this.release();
  }
}
// node_modules/@agentclientprotocol/sdk/dist/v1/methods.js
var methods = {
  agent: {
    initialize: AGENT_METHODS.initialize,
    authenticate: AGENT_METHODS.authenticate,
    logout: AGENT_METHODS.logout,
    auth: {
      status: AGENT_METHODS.auth_status
    },
    quota: {
      status: AGENT_METHODS.quota_status
    },
    providers: {
      list: AGENT_METHODS.providers_list,
      set: AGENT_METHODS.providers_set,
      disable: AGENT_METHODS.providers_disable
    },
    session: {
      new: AGENT_METHODS.session_new,
      load: AGENT_METHODS.session_load,
      list: AGENT_METHODS.session_list,
      delete: AGENT_METHODS.session_delete,
      fork: AGENT_METHODS.session_fork,
      rewind: AGENT_METHODS.session_rewind,
      archive: AGENT_METHODS.session_archive,
      unarchive: AGENT_METHODS.session_unarchive,
      status: AGENT_METHODS.session_status,
      options: AGENT_METHODS.session_options,
      setTitle: AGENT_METHODS.session_set_title,
      resume: AGENT_METHODS.session_resume,
      close: AGENT_METHODS.session_close,
      setMode: AGENT_METHODS.session_set_mode,
      setConfigOption: AGENT_METHODS.session_set_config_option,
      prompt: AGENT_METHODS.session_prompt,
      cancel: AGENT_METHODS.session_cancel
    },
    mcp: {
      message: AGENT_METHODS.mcp_message
    }
  },
  client: {
    session: {
      requestPermission: CLIENT_METHODS.session_request_permission,
      update: CLIENT_METHODS.session_update
    },
    fs: {
      writeTextFile: CLIENT_METHODS.fs_write_text_file,
      readTextFile: CLIENT_METHODS.fs_read_text_file
    },
    terminal: {
      create: CLIENT_METHODS.terminal_create,
      output: CLIENT_METHODS.terminal_output,
      release: CLIENT_METHODS.terminal_release,
      waitForExit: CLIENT_METHODS.terminal_wait_for_exit,
      kill: CLIENT_METHODS.terminal_kill
    },
    mcp: {
      message: CLIENT_METHODS.mcp_message
    },
    elicitation: {
      create: CLIENT_METHODS.elicitation_create,
      complete: CLIENT_METHODS.elicitation_complete
    },
    auth: {
      statusUpdate: CLIENT_METHODS.auth_status_update
    },
    quota: {
      statusUpdate: CLIENT_METHODS.quota_status_update
    }
  },
  protocol: {
    cancelRequest: PROTOCOL_METHODS.cancel_request
  }
};
// node_modules/@agentclientprotocol/sdk/dist/v1/unstable/schema/guards.gen.js
import * as z3 from "zod/v4";
function tagOf(value, key) {
  return typeof value === "object" && value !== null ? value[key] : undefined;
}
var zGuardCreateElicitationRequestForm = zElicitationFormMode.and(z3.object({ mode: z3.literal("form") })).and(z3.object({ message: z3.string() }));
var zGuardCreateElicitationRequestUrl = zElicitationUrlMode.and(z3.object({ mode: z3.literal("url") })).and(z3.object({ message: z3.string() }));
var zGuardCreateElicitationRequestCustom = z3.union([zElicitationSessionScope, zElicitationRequestScope]).and(z3.object({ message: z3.string() }));
var zGuardElicitationPropertySchemaString = zStringPropertySchema.and(z3.object({ type: z3.literal("string") }));
var zGuardElicitationPropertySchemaNumber = zNumberPropertySchema.and(z3.object({ type: z3.literal("number") }));
var zGuardElicitationPropertySchemaInteger = zIntegerPropertySchema.and(z3.object({ type: z3.literal("integer") }));
var zGuardElicitationPropertySchemaBoolean = zBooleanPropertySchema.and(z3.object({ type: z3.literal("boolean") }));
var zGuardElicitationPropertySchemaArray = zMultiSelectPropertySchema.and(z3.object({ type: z3.literal("array") }));
var zGuardMultiSelectItemsString = zStringMultiSelectItems.and(z3.object({ type: z3.literal("string") }));
var zGuardMultiSelectItemsTitled = zTitledMultiSelectItems;
var zGuardCursorAnchorUserMessage = zCursorMessageAnchor.and(z3.object({ type: z3.literal("user_message") }));
var zGuardCursorAnchorAgentMessage = zCursorMessageAnchor.and(z3.object({ type: z3.literal("agent_message") }));
var zGuardCursorAnchorAgentThought = zCursorMessageAnchor.and(z3.object({ type: z3.literal("agent_thought") }));
var zGuardCursorAnchorSessionMessage = zCursorMessageAnchor.and(z3.object({ type: z3.literal("session_message") }));
var zGuardCursorAnchorToolCall = zCursorToolCallAnchor.and(z3.object({ type: z3.literal("tool_call") }));
var zGuardCursorAnchorCompaction = zCursorCompactionAnchor.and(z3.object({ type: z3.literal("compaction") }));
var zGuardStateUpdateRunning = zRunningStateUpdate.and(z3.object({ state: z3.literal("running") }));
var zGuardStateUpdateIdle = zIdleStateUpdate.and(z3.object({ usage: zUsage.nullish() })).and(z3.object({ state: z3.literal("idle") }));
var zGuardStateUpdateRequiresAction = zRequiresActionStateUpdate.and(z3.object({ state: z3.literal("requires_action") }));
var zGuardStateUpdateUnknown = zUnknownStateUpdate.and(z3.object({ state: z3.literal("unknown") }));
var zGuardIdleStateUpdateEndTurn = z3.object({
  stopReason: z3.literal("end_turn")
});
var zGuardIdleStateUpdateMaxTokens = z3.object({
  stopReason: z3.literal("max_tokens")
});
var zGuardIdleStateUpdateMaxTurnRequests = z3.object({
  stopReason: z3.literal("max_turn_requests")
});
var zGuardIdleStateUpdateRefusal = z3.object({
  stopReason: z3.literal("refusal")
});
var zGuardIdleStateUpdateCancelled = z3.object({
  stopReason: z3.literal("cancelled")
});
var zGuardIdleStateUpdateError = zErrorStopReason.and(z3.object({ error: zError.nullish() })).and(z3.object({ stopReason: z3.literal("error") }));
var zGuardIdleStateUpdateNone = z3.object({ stopReason: z3.null().optional() });
var zGuardCreateElicitationResponseAccept = zElicitationAcceptAction.and(z3.object({ action: z3.literal("accept") }));
var zGuardCreateElicitationResponseDecline = z3.object({
  action: z3.literal("decline")
});
var zGuardCreateElicitationResponseCancel = z3.object({
  action: z3.literal("cancel")
});
var CreateElicitationRequest = {
  isForm(value) {
    return tagOf(value, "mode") === "form" && zGuardCreateElicitationRequestForm.safeParse(value).success;
  },
  isUrl(value) {
    return tagOf(value, "mode") === "url" && zGuardCreateElicitationRequestUrl.safeParse(value).success;
  },
  isCustom(value) {
    const tag = tagOf(value, "mode");
    return typeof tag === "string" && !["form", "url"].includes(tag) && zGuardCreateElicitationRequestCustom.safeParse(value).success;
  }
};
var ElicitationPropertySchema = {
  isString(value) {
    return tagOf(value, "type") === "string" && zGuardElicitationPropertySchemaString.safeParse(value).success;
  },
  isNumber(value) {
    return tagOf(value, "type") === "number" && zGuardElicitationPropertySchemaNumber.safeParse(value).success;
  },
  isInteger(value) {
    return tagOf(value, "type") === "integer" && zGuardElicitationPropertySchemaInteger.safeParse(value).success;
  },
  isBoolean(value) {
    return tagOf(value, "type") === "boolean" && zGuardElicitationPropertySchemaBoolean.safeParse(value).success;
  },
  isArray(value) {
    return tagOf(value, "type") === "array" && zGuardElicitationPropertySchemaArray.safeParse(value).success;
  },
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && !["array", "boolean", "integer", "number", "string"].includes(tag);
  }
};
var MultiSelectItems = {
  isString(value) {
    return tagOf(value, "type") === "string" && zGuardMultiSelectItemsString.safeParse(value).success;
  },
  isTitled(value) {
    return tagOf(value, "type") === undefined && zGuardMultiSelectItemsTitled.safeParse(value).success;
  },
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && !["string"].includes(tag);
  }
};
var CursorAnchor = {
  isUserMessage(value) {
    return tagOf(value, "type") === "user_message" && zGuardCursorAnchorUserMessage.safeParse(value).success;
  },
  isAgentMessage(value) {
    return tagOf(value, "type") === "agent_message" && zGuardCursorAnchorAgentMessage.safeParse(value).success;
  },
  isAgentThought(value) {
    return tagOf(value, "type") === "agent_thought" && zGuardCursorAnchorAgentThought.safeParse(value).success;
  },
  isSessionMessage(value) {
    return tagOf(value, "type") === "session_message" && zGuardCursorAnchorSessionMessage.safeParse(value).success;
  },
  isToolCall(value) {
    return tagOf(value, "type") === "tool_call" && zGuardCursorAnchorToolCall.safeParse(value).success;
  },
  isCompaction(value) {
    return tagOf(value, "type") === "compaction" && zGuardCursorAnchorCompaction.safeParse(value).success;
  },
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && ![
      "agent_message",
      "agent_thought",
      "compaction",
      "session_message",
      "tool_call",
      "user_message"
    ].includes(tag);
  }
};
var StateUpdate = {
  isRunning(value) {
    return tagOf(value, "state") === "running" && zGuardStateUpdateRunning.safeParse(value).success;
  },
  isIdle(value) {
    return tagOf(value, "state") === "idle" && zGuardStateUpdateIdle.safeParse(value).success;
  },
  isRequiresAction(value) {
    return tagOf(value, "state") === "requires_action" && zGuardStateUpdateRequiresAction.safeParse(value).success;
  },
  isUnknown(value) {
    return tagOf(value, "state") === "unknown" && zGuardStateUpdateUnknown.safeParse(value).success;
  },
  isCustom(value) {
    const tag = tagOf(value, "state");
    return typeof tag === "string" && !["idle", "requires_action", "running", "unknown"].includes(tag);
  }
};
var IdleStateUpdate = {
  isEndTurn(value) {
    return tagOf(value, "stopReason") === "end_turn" && zGuardIdleStateUpdateEndTurn.safeParse(value).success;
  },
  isMaxTokens(value) {
    return tagOf(value, "stopReason") === "max_tokens" && zGuardIdleStateUpdateMaxTokens.safeParse(value).success;
  },
  isMaxTurnRequests(value) {
    return tagOf(value, "stopReason") === "max_turn_requests" && zGuardIdleStateUpdateMaxTurnRequests.safeParse(value).success;
  },
  isRefusal(value) {
    return tagOf(value, "stopReason") === "refusal" && zGuardIdleStateUpdateRefusal.safeParse(value).success;
  },
  isCancelled(value) {
    return tagOf(value, "stopReason") === "cancelled" && zGuardIdleStateUpdateCancelled.safeParse(value).success;
  },
  isError(value) {
    return tagOf(value, "stopReason") === "error" && zGuardIdleStateUpdateError.safeParse(value).success;
  },
  isNone(value) {
    return (tagOf(value, "stopReason") === null || tagOf(value, "stopReason") === undefined) && zGuardIdleStateUpdateNone.safeParse(value).success;
  },
  isCustom(value) {
    const tag = tagOf(value, "stopReason");
    return typeof tag === "string" && ![
      "cancelled",
      "end_turn",
      "error",
      "max_tokens",
      "max_turn_requests",
      "refusal"
    ].includes(tag);
  }
};
var CreateElicitationResponse = {
  isAccept(value) {
    return tagOf(value, "action") === "accept" && zGuardCreateElicitationResponseAccept.safeParse(value).success;
  },
  isDecline(value) {
    return tagOf(value, "action") === "decline" && zGuardCreateElicitationResponseDecline.safeParse(value).success;
  },
  isCancel(value) {
    return tagOf(value, "action") === "cancel" && zGuardCreateElicitationResponseCancel.safeParse(value).success;
  },
  isCustom(value) {
    const tag = tagOf(value, "action");
    return typeof tag === "string" && !["accept", "cancel", "decline"].includes(tag);
  }
};

// node_modules/@agentclientprotocol/sdk/dist/v1/acp.js
function ndJsonStream2(output, input, options) {
  return ndJsonStream(output, input, options);
}
// node_modules/@agentclientprotocol/sdk/dist/mcp/core.js
var MCP_MESSAGE_METHOD = "mcp/message";
var MCP_PROTOCOL_VERSION = "2026-07-28";
var MCP_META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
var MCP_META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
var MCP_META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
var McpBindingErrorCode = {
  invalidParams: -32602,
  requestCancelled: -32800,
  overloaded: -32004,
  resourceNotFound: -32002,
  internalError: -32603
};
function isMcpServerAcp(server) {
  return isJsonObject(server) && server.type === "acp" && typeof server.name === "string" && typeof server.serverId === "string";
}

class McpProtocolError extends Error {
  code;
  data;
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
    this.name = "McpProtocolError";
  }
  toMcpError() {
    return this.data === undefined ? { code: this.code, message: this.message } : { code: this.code, message: this.message, data: this.data };
  }
}

class McpSessionError extends Error {
  constructor(message) {
    super(message);
    this.name = "McpSessionError";
  }
}
function generateId(prefix) {
  return `${prefix}:${globalThis.crypto.randomUUID()}`;
}
function routeKey(serverId, requestId) {
  return JSON.stringify([serverId, requestId]);
}
function isJsonObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function optionalObject(value) {
  if (value === undefined || value === null)
    return;
  return isJsonObject(value) ? value : false;
}
function envelopeOf(params) {
  return {
    serverId: params.serverId,
    requestId: params.requestId,
    method: params.method,
    params: params.params ?? undefined,
    sessionId: params.sessionId ?? undefined,
    toolCallId: params.toolCallId ?? undefined,
    meta: params._meta ?? undefined
  };
}
function isMcpErrorObject(value) {
  return isJsonObject(value) && Number.isInteger(value.code) && typeof value.message === "string";
}
function validOutgoingOutcome(outcome) {
  if (!isJsonObject(outcome))
    return;
  const hasResult = Object.hasOwn(outcome, "result");
  const hasError = Object.hasOwn(outcome, "error");
  if (hasResult === hasError)
    return;
  if (hasResult && outcome.result === undefined)
    return;
  if (hasError && !isMcpErrorObject(outcome.error))
    return;
  return parseMcpOutcome(outcome);
}
function parseMcpOutcome(value) {
  if (!isJsonObject(value))
    return;
  const meta = optionalObject(value._meta);
  const carrierMeta = meta === false || meta === undefined ? {} : { _meta: meta };
  if (Object.hasOwn(value, "result")) {
    return { result: value.result, ...carrierMeta };
  }
  if (isMcpErrorObject(value.error)) {
    return { error: value.error, ...carrierMeta };
  }
  return;
}
function withMcpRequestMeta(params, options = {}) {
  const base = params ?? {};
  const existing = optionalObject(base._meta);
  const meta = { ...existing || {} };
  if (!Object.hasOwn(meta, MCP_META_PROTOCOL_VERSION)) {
    meta[MCP_META_PROTOCOL_VERSION] = MCP_PROTOCOL_VERSION;
  }
  if (!Object.hasOwn(meta, MCP_META_CLIENT_CAPABILITIES)) {
    meta[MCP_META_CLIENT_CAPABILITIES] = options.clientCapabilities ?? {};
  }
  if (options.clientInfo && !Object.hasOwn(meta, MCP_META_CLIENT_INFO)) {
    meta[MCP_META_CLIENT_INFO] = options.clientInfo;
  }
  return { ...base, _meta: meta };
}

class ConnectionState {
  create;
  states = new WeakMap;
  constructor(create) {
    this.create = create;
  }
  get(cx) {
    let state = this.states.get(cx);
    if (!state) {
      state = this.create();
      this.states.set(cx, state);
    }
    return state;
  }
  peek(cx) {
    return this.states.get(cx);
  }
}

class McpOverAcpProvider {
  connections = new ConnectionState(() => ({ servers: new Map, usedIds: new Set }));
  registerServer(context, options) {
    const connection = this.connections.get(connectionOf(context));
    const serverId = options.serverId ?? generateId(options.name);
    if (connection.usedIds.has(serverId)) {
      throw new Error(`MCP server ID ${serverId} was already registered on this connection`);
    }
    const maxActiveRequests = options.maxActiveRequests ?? 64;
    if (!Number.isInteger(maxActiveRequests) || maxActiveRequests < 1) {
      throw new RangeError("maxActiveRequests must be a positive integer");
    }
    connection.usedIds.add(serverId);
    const entry = {
      serverId,
      handler: options.handler,
      admit: options.admit,
      maxActiveRequests,
      active: new Map,
      controller: new AbortController
    };
    connection.servers.set(serverId, entry);
    return new McpServerRegistration(options.name, serverId, async () => {
      if (connection.servers.get(serverId) !== entry)
        return;
      connection.servers.delete(serverId);
      entry.controller.abort(new Error(`MCP server ${serverId} registration was disposed`));
      await Promise.allSettled([...entry.active.values()].map((operation) => operation.settled));
    });
  }
  handleRequest = async (context) => {
    const envelope = envelopeOf(context.params);
    const server = this.connections.peek(connectionOf(context.agent))?.servers.get(envelope.serverId);
    if (!server) {
      throw new RequestError(McpBindingErrorCode.resourceNotFound, "MCP server registration unavailable", { serverId: envelope.serverId });
    }
    if (server.active.has(envelope.requestId)) {
      throw RequestError.invalidParams({ serverId: envelope.serverId, requestId: envelope.requestId }, "duplicate active MCP request ID");
    }
    if (server.active.size >= server.maxActiveRequests) {
      throw new RequestError(McpBindingErrorCode.overloaded, "MCP-over-ACP active request limit exceeded", { serverId: envelope.serverId });
    }
    const controller = new AbortController;
    const abortFrom = (source) => () => controller.abort(source.reason);
    const onCancel = abortFrom(context.signal);
    const onDispose = abortFrom(server.controller.signal);
    if (context.signal.aborted)
      onCancel();
    context.signal.addEventListener("abort", onCancel, { once: true });
    server.controller.signal.addEventListener("abort", onDispose, {
      once: true
    });
    let done = false;
    const settled = runServerHandler(server, envelope, connectionOf(context.agent), controller.signal, () => done);
    server.active.set(envelope.requestId, { settled });
    try {
      return await settled;
    } catch (error) {
      throw toOuterError(error, controller.signal, envelope);
    } finally {
      done = true;
      context.signal.removeEventListener("abort", onCancel);
      server.controller.signal.removeEventListener("abort", onDispose);
      server.active.delete(envelope.requestId);
    }
  };
}
async function runServerHandler(server, envelope, cx, signal, isDone) {
  await Promise.resolve();
  const meta = optionalObject(envelope.params?._meta);
  const protocolVersion = meta ? meta[MCP_META_PROTOCOL_VERSION] : undefined;
  const clientCapabilities = meta ? meta[MCP_META_CLIENT_CAPABILITIES] : undefined;
  if (typeof protocolVersion !== "string") {
    return invalidMcpParams(`missing ${MCP_META_PROTOCOL_VERSION} in params._meta`);
  }
  if (protocolVersion !== MCP_PROTOCOL_VERSION) {
    return {
      error: {
        code: -32022,
        message: "Unsupported protocol version",
        data: {
          supported: [MCP_PROTOCOL_VERSION],
          requested: protocolVersion
        }
      }
    };
  }
  if (!isJsonObject(clientCapabilities)) {
    return invalidMcpParams(`missing ${MCP_META_CLIENT_CAPABILITIES} in params._meta`);
  }
  if (signal.aborted) {
    throw signal.reason;
  }
  if (server.admit) {
    try {
      await server.admit(admissionRequest(envelope, signal));
    } catch (error) {
      throw error instanceof McpSessionError ? error : new AdmissionFailure(error);
    }
    if (signal.aborted) {
      throw signal.reason;
    }
  }
  const { serverId, requestId, sessionId } = envelope;
  let outcome;
  try {
    outcome = await server.handler({
      serverId,
      requestId,
      method: envelope.method,
      params: envelope.params,
      protocolVersion,
      clientCapabilities,
      clientInfo: meta ? meta[MCP_META_CLIENT_INFO] : undefined,
      sessionId,
      toolCallId: envelope.toolCallId,
      envelopeMeta: envelope.meta,
      signal,
      async notify(method, params) {
        if (isDone())
          return;
        await cx.sendNotification(MCP_MESSAGE_METHOD, {
          serverId,
          requestId,
          method,
          ...params === undefined ? {} : { params }
        });
      }
    });
  } catch (error) {
    if (!(error instanceof McpProtocolError))
      throw error;
    outcome = { error: error.toMcpError() };
  }
  const valid = validOutgoingOutcome(outcome);
  if (!valid) {
    throw new BindingFailure("MCP server handler produced an invalid outcome: expected exactly one of a defined `result` or an `error` with an integer `code` and string `message`");
  }
  return valid;
}
function admissionRequest(envelope, signal) {
  const { serverId, requestId, method, params, sessionId, toolCallId } = envelope;
  const reject = (message) => {
    throw new McpSessionError(message);
  };
  const sessionRequired = "this MCP server needs to know which ACP session the request is for, " + "and the agent did not say";
  return {
    serverId,
    requestId,
    method,
    params,
    toolName: method === "tools/call" && typeof params?.name === "string" ? params.name : undefined,
    sessionId,
    toolCallId,
    signal,
    requireSession: () => sessionId ?? reject(sessionRequired),
    rejectSession: (message) => reject(message ?? (sessionId === undefined ? sessionRequired : `this MCP server rejected sessionId ${JSON.stringify(sessionId)}`))
  };
}

class BindingFailure extends Error {
}

class AdmissionFailure extends Error {
  thrown;
  constructor(thrown) {
    super("MCP server admission check failed");
    this.thrown = thrown;
  }
}
function invalidMcpParams(message) {
  return { error: { code: -32602, message: `Invalid params: ${message}` } };
}
function toOuterError(error, signal, envelope) {
  if (signal.aborted || error instanceof RequestError && error.code === McpBindingErrorCode.requestCancelled) {
    return RequestError.requestCancelled();
  }
  if (error instanceof McpSessionError) {
    return RequestError.invalidParams({
      serverId: envelope.serverId,
      ...envelope.sessionId === undefined ? {} : { sessionId: envelope.sessionId }
    }, error.message);
  }
  if (error instanceof BindingFailure) {
    return new RequestError(McpBindingErrorCode.internalError, error.message);
  }
  const thrown = error instanceof AdmissionFailure ? error.thrown : error;
  return new RequestError(McpBindingErrorCode.internalError, error instanceof AdmissionFailure ? error.message : "MCP server handler failed", {
    details: thrown instanceof Error ? thrown.message : String(thrown),
    ...thrown instanceof RequestError ? { code: thrown.code } : {}
  });
}

class McpServerRegistration {
  name;
  serverId;
  release;
  constructor(name, serverId, release) {
    this.name = name;
    this.serverId = serverId;
    this.release = release;
  }
  get declaration() {
    return { type: "acp", name: this.name, serverId: this.serverId };
  }
  dispose() {
    return this.release();
  }
  [Symbol.asyncDispose]() {
    return this.dispose();
  }
}

class McpOverAcpCaller {
  options;
  connections = new ConnectionState(() => new Map);
  constructor(options = {}) {
    this.options = options;
  }
  async request(context, serverId, method, params, options = {}) {
    const cx = connectionOf(context);
    const routes = this.connections.get(cx);
    const { sessionId, toolCallId } = options;
    if (toolCallId != null && sessionId == null) {
      throw new Error(`MCP request for tool call ${toolCallId} has no sessionId. Pass the ` + `sessionId of the session that reports this tool call, or leave ` + `toolCallId out`);
    }
    const requestId = options.requestId ?? generateId("mcp-request");
    const key = routeKey(serverId, requestId);
    if (routes.has(key)) {
      throw new Error(`MCP request ${requestId} is already active for server ${serverId}`);
    }
    routes.set(key, options.onNotification ?? (() => {}));
    try {
      const response = await cx.sendRequest(MCP_MESSAGE_METHOD, {
        serverId,
        requestId,
        method,
        params: withMcpRequestMeta(params, this.options),
        ...sessionId != null ? { sessionId } : {},
        ...toolCallId != null ? { toolCallId } : {},
        ...options._meta ? { _meta: options._meta } : {}
      }, undefined, options.signal ? { cancellationSignal: options.signal } : undefined);
      const outcome = parseMcpOutcome(response);
      if (!outcome) {
        throw new RequestError(McpBindingErrorCode.internalError, "Invalid MCP-over-ACP response carrier", { response });
      }
      return outcome;
    } finally {
      routes.delete(key);
    }
  }
  handleNotification = (context) => {
    const envelope = envelopeOf(context.params);
    const listener = this.connections.peek(connectionOf(context.client))?.get(routeKey(envelope.serverId, envelope.requestId));
    if (!listener)
      return;
    try {
      listener({
        method: envelope.method,
        ...envelope.params === undefined ? {} : { params: envelope.params },
        ...envelope.meta === undefined ? {} : { _meta: envelope.meta }
      });
    } catch (error) {
      console.error("MCP-over-ACP notification listener failed", error);
    }
  };
}
export {
  AGENT_METHODS,
  ActiveSession,
  AgentApp,
  AgentContext,
  CLIENT_METHODS,
  ClientApp,
  ClientContext,
  CreateElicitationRequest,
  CreateElicitationResponse,
  CursorAnchor,
  DEFAULT_MAX_MESSAGE_BYTES,
  ElicitationPropertySchema,
  IdleStateUpdate,
  MCP_MESSAGE_METHOD,
  MCP_META_CLIENT_CAPABILITIES,
  MCP_META_CLIENT_INFO,
  MCP_META_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSION,
  McpBindingErrorCode,
  McpOverAcpCaller,
  McpOverAcpProvider,
  McpProtocolError,
  McpServerRegistration,
  McpSessionError,
  MessageTooLargeError,
  MultiSelectItems,
  PROTOCOL_METHODS,
  PROTOCOL_VERSION,
  PROXY_METHODS,
  RequestError,
  SessionBuilder,
  StateUpdate,
  TerminalHandle,
  agent,
  client,
  isMcpServerAcp,
  methods,
  ndJsonStream2 as ndJsonStream,
  parseMcpOutcome,
  withMcpRequestMeta
};
