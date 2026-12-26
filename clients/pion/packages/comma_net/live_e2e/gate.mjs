// What stands between the app and the server for run.sh's `faults` part, and for that part alone: every request goes on
// to the server and every answer back as they are, but for those a rule is set for. A rule can hold a request, or
// answer it in the server's place: what it shows is what the client does with such an answer, not when the server gives
// one. A rule is one sign-in's (its bearer) and one method and path's, so runs beside each other never meet, and it
// counts what it took: a step that set one holds only once the count says it was met.
//
//   PUT    /__gate/<id>  {bearer, method, path, times?, hold?, answer?: {status, body}}   (`path` without its query)
//   GET    /__gate/<id>  {hits, held}
//   DELETE /__gate/<id>  the same, once more: the rule is gone, and what it held goes on (to its `answer`, if it has one)
import http from "node:http";

const server = { host: "comma", port: 4200 };
const rules = new Map();

function forward(request, response) {
  const onward = http.request(
    {
      ...server,
      method: request.method,
      path: request.url,
      headers: request.rawHeaders,
      // (a connection of its own: none of the server's idle ones ends under a request)
      agent: false,
    },
    (answer) => {
      response.writeHead(answer.statusCode, answer.statusMessage, answer.rawHeaders);
      response.flushHeaders();
      answer.pipe(response);
      answer.on("error", () => response.destroy());
    },
  );
  onward.on("error", (error) => {
    if (!response.destroyed) console.log(`${request.method} ${request.url}: ${error.message}`);
    response.destroy();
  });
  response.on("close", () => onward.destroy());
  request.pipe(onward);
}

function say(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
}

function control(request, response) {
  const id = request.url;
  const rule = rules.get(id);
  if (request.method === "PUT") {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (more) => (text += more));
    request.on("end", () => {
      rules.set(id, { times: Infinity, ...JSON.parse(text), hits: 0, held: [] });
      say(response, 200, { hits: 0, held: 0 });
    });
    return;
  }
  if (!rule) return say(response, 404, { error: "no such rule" });
  say(response, 200, { hits: rule.hits, held: rule.held.length });
  if (request.method === "DELETE") {
    rules.delete(id);
    for (const go of rule.held) go();
  }
}

http
  .createServer((request, response) => {
    if (request.url.startsWith("/__gate/")) return control(request, response);
    const path = request.url.split("?")[0];
    const rule = [...rules.values()].find(
      (x) =>
        request.headers.authorization === `Bearer ${x.bearer}` &&
        request.method === x.method &&
        path === x.path &&
        x.hits < x.times,
    );
    if (!rule) return forward(request, response);
    rule.hits += 1;
    console.log(`${request.method} ${path}: ${rule.hold ? "held" : `answered ${rule.answer.status}`}`);
    const go = () => {
      if (response.destroyed) return;
      if (!rule.answer) return forward(request, response);
      request.resume();
      say(response, rule.answer.status, rule.answer.body);
    };
    if (rule.hold) rule.held.push(go);
    else go();
  })
  .listen(4300, "0.0.0.0");
