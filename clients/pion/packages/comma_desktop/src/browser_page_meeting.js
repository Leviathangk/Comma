// Whether a Google Meet page of the sidebar browser is in a call, asked by the app (src/browser_meeting.pion), in the
// main frame of each document before its scripts: it says that its document is there, then answers each question put
// under the tab's nonce. The page gets no way to the app: only `__commaMeeting.ask`, which without the nonce does
// nothing. Any other site gets nothing at all.
(function (nonce) {
  "use strict";
  const bridge = globalThis.invarHost || globalThis.mbuiHost;
  if (globalThis.top !== globalThis.self || location.origin !== "https://meet.google.com" || !bridge || typeof bridge.post !== "function") return;
  const post = bridge.post.bind(bridge);
  let doc = "";
  // (words made of strings alone: no object of ours for a page's `toJSON` to read the nonce from)
  const quoted = JSON.stringify;
  const tell = (rest) => {
    try {
      post('{"commaMeeting":1,"nonce":' + quoted(nonce) + ',"doc":' + quoted(doc) + "," + rest + "}");
    } catch (_) {}
  };
  // (as the Electron app's `googleMeetJoinedSource`: the room's address is the lobby's too and a call may be silent, so
  // what says it is joined is the hang-up button's icon, the same in every language)
  const joined = () =>
    Array.from(document.querySelectorAll('button, [role="button"]')).some((button) => {
      if (!button.getClientRects().length || getComputedStyle(button).visibility === "hidden") return false;
      return Array.from(button.querySelectorAll("i, span")).some((icon) => icon.textContent?.trim() === "call_end");
    });
  const ask = (under, req) => {
    if (under !== nonce) return;
    let answer = false;
    try {
      answer = joined() === true;
    } catch (_) {}
    tell('"req":' + Number(req) + ',"at":' + quoted(location.origin + location.pathname) + ',"joined":' + answer);
  };
  Object.defineProperty(globalThis, "__commaMeeting", { value: Object.freeze({ ask }) });
  // (named anew each time it is there: a question from before it was left is not waited on once it is gone back to)
  const here = () => {
    doc = String(performance.timeOrigin) + ":" + String(Math.random());
    tell('"here":true');
  };
  here();
  globalThis.addEventListener("pageshow", (event) => event.persisted && here(), true);
})
