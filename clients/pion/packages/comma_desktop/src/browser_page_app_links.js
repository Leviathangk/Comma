// A Mini App's run address opened from the sidebar browser's pages, run at the start of every document of a tab and of
// its frames, before any script of the page's own and before the picker takes the bridge (`NativeView::browser`'s
// `preload`, browser_inspect.pion's `browser_page_preload`): what the Electron app's `handleAppLink` stops in Main
// (browser-sidebar/index.ts), a page's web view having no such hook of its own. Such an address is not gone to; the app
// is told it (`{"commaAppLink":1}`) and opens the app (browser_app_links.pion, which reads it again).
//
// `origins`: Comma's own (config's `parseMiniAppRunLink`; this machine's always are). `inFrames` false: this host hears
// no frame, whose links are let be. A link followed, a window opened and, where the web view has the Navigation API, a
// script's or a form's move are stopped before any request. What comes in another way (a redirect, a script's move where
// there is no such API) is told once its document starts (`landed`).
function installBrowserSidebarAppLinks(origins, inFrames) {
  const bridge = globalThis.invarHost || globalThis.mbuiHost;
  const topFrame = globalThis.top === globalThis.self;
  if (!bridge || typeof bridge.post !== "function" || !(topFrame || inFrames)) return;

  const say = bridge.post.bind(bridge);
  const stringify = JSON.stringify;
  const listen = globalThis.addEventListener.bind(globalThis);
  const Address = globalThis.URL;
  const local = ["localhost", "127.0.0.1", "[::1]"];

  // The run address `value` names from this document, as `parseMiniAppRunLink` takes it; undefined for any other.
  const runLink = (value) => {
    try {
      const url = new Address(value, document.baseURI);
      if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined;
      if (!local.includes(url.hostname) && !origins.includes(url.origin)) return undefined;
      if (url.pathname !== "/" || !url.hash.startsWith("#/apps/")) return undefined;
      const route = new Address(url.hash.slice(1), "https://route.invalid");
      if (!route.pathname.startsWith("/apps/") || !/\/run\/?$/.test(route.pathname)) return undefined;
      return `${url.origin}/#${route.pathname}${route.search}`;
    } catch {
      return undefined;
    }
  };
  const tell = (url, landed) => {
    try {
      say(stringify({ commaAppLink: 1, url, landed }));
    } catch {}
  };
  // (a move within this document is its own, never a navigation)
  const within = (value) => {
    try {
      return new Address(value, document.baseURI).href.split("#")[0] === globalThis.location.href.split("#")[0];
    } catch {
      return false;
    }
  };

  // (after the page's own handlers: a link they took is theirs)
  const followed = (event) => {
    if (event.defaultPrevented || (event.type === "auxclick" && event.button !== 1)) return;
    const link = event.composedPath().find((node) => node.localName === "a" && typeof node.href === "string" && node.href);
    if (!link) return;
    const url = runLink(link.href);
    const away =
      event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey ||
      (link.target && link.target !== "_self");
    if (!url || (!away && within(link.href))) return;
    event.preventDefault();
    tell(url, false);
  };
  listen("click", followed);
  listen("auxclick", followed);

  const open = globalThis.open;
  if (typeof open === "function") {
    globalThis.open = new Proxy(open, {
      apply(target, self, args) {
        const url = args.length > 0 ? runLink(args[0]) : undefined;
        if (!url) return Reflect.apply(target, self, args);
        tell(url, false);
        return null;
      },
    });
  }

  globalThis.navigation?.addEventListener("navigate", (event) => {
    if (!event.cancelable || event.destination.sameDocument) return;
    if (event.navigationType !== "push" && event.navigationType !== "replace") return;
    const url = runLink(event.destination.url);
    if (!url) return;
    event.preventDefault();
    tell(url, false);
  });

  // (one gone back to or loaded again stays the page it is)
  if (topFrame) {
    const url = runLink(globalThis.location.href);
    const how = globalThis.performance?.getEntriesByType?.("navigation")[0]?.type;
    if (url && (how === undefined || how === "navigate")) tell(url, true);
  }
}
