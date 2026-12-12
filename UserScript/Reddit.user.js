// ==UserScript==
// @name          Reddit Comments II
// @namespace     https://github.com/maptracker/confFiles/tree/master/UserScript
// @match         http://www.reddit.com/*/comments/*
// @match         http://np.reddit.com/*/comments/*
// @match         https://np.reddit.com/*/comments/*
// @match         http://www.reddit.com/user/*
// @match         https://www.reddit.com/*/comments/*
// @match         https://www.reddit.com/comments/*
// @match         https://www.reddit.com/user/*
// @match         https://www.reddit.com/r/*
// @match         https://www.reddit.com/
// @match         https://www.reddit.com/?*
// @match         https://www.reddit.com/login/*
// @match         https://old.reddit.com/*
// @match         https://www.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/*/comments/*
// @match         https://www.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/comments/*
// @match         https://www.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/user/*
// @match         https://www.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/r/*
// @match         https://www.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/
// @match         https://www.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/?*
// @match         https://www.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/login/*
// @match         https://old.reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion/*
// @description   Colorizes posts and comments by count
// @version       1.4
// @grant         none
// ==/UserScript==

/* General Goals

* Browse reddit without an account, and on both Tor and "open web"
* Remove annoying/unused elements
* Have web pages honor core browser behavior (eg I want Ctrl-mouse wheel to zoom,
  and not require a web widget to do that, or be blocked by some on-page style or script)
* Simplify layout (eg the `old.reddit.com` framework, now blocked behind login)
* Minimize gratitous page whitespace

*/

// Redirect to old version of Reddit if needed
// useOld(); // Summer 2026 Reddit is killing Old Reddit

// All comment (or post) elements, as {el, score} objects
const coms = [];
// ID of the comment range slider
const comRangeFilter = "comRangeFilter";
const comAreaClass = "commentarea";
const comEl = document.querySelector("." + comAreaClass);
const noteEl = document.createElement("div");
// Will hold the top-by-date sorter target, if it's found
let topTarg = null;
// Tracking how many times we tried to find content
let contentSearchCount = 0;
let waitingForTitle = 0;
let opAuthor = "DummyInitialValue";

logX("-- Reddit Comment Highlighter --");

// Start the cascade looking to configure New Reddit
let infoDiv, newSpace, contentDiv, commentDiv, moreDiv;
// The shreddit-post element, once found (clearPost() removes it from the page)
let postEl = null;
// Lookup to help rebuild comment hierarchy: thingid => relocated div
const comLookup = new Map();
// Original shreddit-comment elements already handled
const doneComs = new WeakSet();

// Post types relocateByType() and probeForContent() know how to show
const knownPostTypes = ["text", "image", "gallery", "video", "link"];

// Rescans the comments shortly after the page changes: a burst of changes
// costs one pass. The changes a pass makes itself trigger one more pass,
// which finds nothing new and changes nothing.
const scheduleScan = batchCalls(scanComments, 200);

// sessionStorage key counting automatic retries from login or humanity walls
const wallRetryKey = "redditCommentsWallRetries";
const wallRetryMax = 10;

// Start the handler for this page type, then the general page tweaks
if (identifyContext() !== "wall") setTimeout(modifyDoc, 3000);

function modifyDoc() {
  doubleNext();
  highlightX();
  filterButtons();
  colorRecentness();
  torSwap();
  basicHyperlinks();
}

function doubleNext() {
  for (const but of document.querySelectorAll(".next-button")) {
    const a = but.querySelector("a");
    if (!a) continue;
    const href = a.href;
    if (/count=/.test(href) && !/\+/.test(href)) {
      a.href = doubleSubUrl(href);
      logX("[-] Reddit Comments - Patched Next url");
    }
    but.style.backgroundColor = "green";
  }
}

/**
 * Rewrites "/r/<sr>/" in a URL to "/r/<sr>+<sr>/". URLs that already name
 * more than one subreddit are left alone.
 * @param {string} href The URL.
 * @return {string} The rewritten URL.
 */
function doubleSubUrl(href) {
  if (/\/r\/[^/]*\+/.test(href)) return href;
  return href.replace(/\/r\/([^/+]+)\//, (_, sr) => `/r/${sr}+${sr}/`);
}

/**
 * Works out what kind of page this is and starts the matching handler.
 * @return {?string} "wall" (login or humanity check), "post", "feed" (the
 *     front page, or a New layout subreddit page), "listing" (an Old layout
 *     subreddit page), or null for pages handled only by modifyDoc().
 */
function identifyContext() {
  if (/^\/login\/?/.test(window.location.pathname)) {
    handleLoginPage();
    return "wall";
  }
  if (/Prove your humanity/i.test(document.title)) {
    handleHumanityPage();
    return "wall";
  }
  // Any other page means a previous wall (if any) was got past
  sessionStorage.removeItem(wallRetryKey);

  const isComment = /\/comments\//.test(window.location.pathname);
  const isNew = /^www\./.test(window.location.hostname);
  if (isComment && isNew) {
    // New Reddit comment page
    makeNewSpace();
    // Start waiting for content to appear
    relocateMetadata();
    return "post";
  }
  if (
    isNew &&
    /^\/(r\/popular(\/[a-z]+)?\/?)?$/.test(window.location.pathname)
  ) {
    // Front page ("/", or "/r/popular/<sort>/" once a sort is picked).
    // Started from a timeout so that every top-level declaration of this
    // script is initialized first.
    setTimeout(startLedger, 0);
    return "feed";
  }
  // A subreddit's listing, optionally sorted: /r/<sr>/, /r/a+b/top/
  const isSubList =
    /^\/r\/[^/]+\/((best|hot|new|rising|controversial|top)\/?)?$/.test(
      window.location.pathname
    );
  if (isSubList && document.querySelector("#siteTable.linklisting")) {
    // Old layout: a static page of posts
    setTimeout(startListingLedger, 0);
    return "listing";
  }
  if (isSubList && isNew) {
    // New layout: a feed like the front page's
    setTimeout(startLedger, 0);
    return "feed";
  }
  // Does not look like this page has content we're prepared to deal with
  return null;
}

/**
 * Reads the page the login wall interrupted, from the `dest` parameter.
 * @return {?string} The destination URL, or null if missing, not on Reddit,
 *     or itself a login page.
 */
function loginDestination() {
  const raw = new URLSearchParams(window.location.search).get("dest");
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw, window.location.origin);
  } catch (e) {
    return null;
  }
  const host = url.hostname;
  const onReddit =
    host === window.location.hostname || /(^|\.)reddit\.com$/.test(host);
  if (!onReddit || /^\/login/.test(url.pathname)) return null;
  return url.href;
}

/**
 * Handles the "Log in to continue" wall, which moves to /login/ and names
 * the interrupted page in its `dest` parameter.
 */
function handleLoginPage() {
  const dest = loginDestination();
  if (!dest) {
    logX("[x] Reddit Comments - Login page without a usable destination");
    return;
  }
  showContinueBox(dest, "---", "faceplate-form#login");
}

/**
 * Handles the "Prove your humanity" wall, which is served at the requested
 * URL itself, so a reload is all that is needed. The reCAPTCHA is left
 * visible, so it can still be solved by hand.
 */
function handleHumanityPage() {
  showContinueBox(window.location.href, "+++", null);
}

/**
 * Shows a box linking to the interrupted page, and retries that page every
 * 5-15 seconds, up to wallRetryMax times per tab.
 * @param {string} dest The page to go to.
 * @param {string} tabTitle Replacement page title, to spot the tab.
 * @param {?string} hideSelector CSS selector for wall elements to hide.
 */
function showContinueBox(dest, tabTitle, hideSelector) {
  document.title = tabTitle;
  const style = document.createElement("style");
  // pointer-events and the event handling below keep the whole box
  // clickable even if Reddit's page tries to block or capture clicks
  style.textContent = `
    #continueLink {
      position: fixed; top: 10px; left: 50%; transform: translateX(-50%);
      z-index: 2147483647; display: block; text-align: center;
      padding: 12px 24px; border: 2px solid black; border-radius: 6px;
      background: cyan; color: black; text-decoration: none;
      font-size: 1.2em; cursor: pointer; pointer-events: auto !important;
    }
    #continueLink:hover { background: yellow; }
    #continueLink * { pointer-events: none !important; }
    #continueLink .continueTitle { font-size: 1.5em; font-weight: bold; }
    #continueLink .continueNote { font-size: 0.8em; font-style: italic; }
  `;
  if (hideSelector) {
    style.textContent += `${hideSelector} { display: none !important; }`;
  }
  document.head.appendChild(style);

  // The whole box is one link, so clicking anywhere on it works
  const link = document.createElement("a");
  link.id = "continueLink";
  link.href = dest;
  const title = document.createElement("div");
  title.className = "continueTitle";
  title.textContent = "Continue to page";
  const target = document.createElement("div");
  target.textContent = dest;
  const note = document.createElement("div");
  note.className = "continueNote";
  link.append(title, target, note);
  document.body.appendChild(link);
  // Navigate ourselves, so Reddit's own click handling can't intercept a
  // plain left click. Other clicks (eg middle-click) keep normal behavior.
  link.addEventListener("click", (e) => {
    if (e.button !== 0 || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    goToPage(dest);
  });

  const tries = Number(sessionStorage.getItem(wallRetryKey)) || 0;
  if (tries >= wallRetryMax) {
    note.textContent = `Stopped after ${wallRetryMax} automatic retries`;
    logX("[x] Reddit Comments - Automatic retries exhausted");
    return;
  }
  // 5-15 seconds, with the whole window 3 seconds later for each retry
  const delay = (5 + 3 * tries + Math.random() * 10) * 1000;
  const secs = Math.round(delay / 1000);
  note.textContent = `Automatic retry ${tries + 1} of ${wallRetryMax} in ${secs} seconds`;
  setTimeout(() => {
    sessionStorage.setItem(wallRetryKey, String(tries + 1));
    goToPage(dest);
  }, delay);
}

/**
 * Loads a page, reloading if it is the current one (assigning the same URL
 * would not reload a page whose URL has a #fragment).
 * @param {string} dest The page to load.
 */
function goToPage(dest) {
  if (dest === window.location.href) {
    window.location.reload();
  } else {
    window.location.href = dest;
  }
}

function makeNewSpace() {
  setStyles();
  newSpace = document.createElement("div");
  newSpace.id = "newSpace";
  document.body.insertBefore(newSpace, document.body.firstChild);
  infoDiv = document.createElement("div");
  infoDiv.id = "infoDiv";
  newSpace.appendChild(infoDiv);
  logX(`[0] Reddit Comments II - Created ${infoDiv.id}`);
}

function relocateMetadata() {
  if (!newSpace) {
    logX("[x] Reddit Comments - Metadata relocation didn't find newSpace");
    return null;
  }
  postEl = document.querySelector("shreddit-post");
  if (!postEl) return retryLater(relocateMetadata, "shreddit-post");
  const postSroot = postEl.shadowRoot;
  if (!postSroot) return retryLater(relocateMetadata, "post's shadowRoot");
  const acts = postSroot.querySelector("rpl-action-bar");
  if (!acts) return retryLater(relocateMetadata, "rpl-action-bar");
  // Check this before moving anything, so a retry finds everything in place
  const info = document.getElementById("pdp-credit-bar");
  if (!info) return retryLater(relocateMetadata, "pdp-credit-bar");

  opAuthor = postEl.getAttribute("author");
  logX(`[1] Reddit Comments II - Metadata found. Author: ${opAuthor}`);
  // The topBar is a table holding simplified information about this page
  // Upvotes
  const num = acts.querySelector("faceplate-number");
  const pts = num ? num.getAttribute("number") : postEl.getAttribute("score");
  const numTD = makeCell(num || pts || "?");
  applyStyle(scoreToStyle(pts).style, numTD);
  const topBar = [numTD];
  // Upvote ratio
  const upr = postEl.getAttribute("upvote-ratio");
  if (upr) topBar.push(makeCell(`${Math.round(100 * upr)}%`, "Upvote Ratio"));
  topBar.push(
    makeCell(
      info.querySelector(".author-name") || opAuthor || "Unknown Author"
    ),
    makeCell(info.querySelector("faceplate-timeago") || "Unknown Date"),
    makeCell(info.querySelector("faceplate-hovercard") || "Unknown Subreddit")
  );
  logX(`[2] Reddit Comments II - Info bar with ${topBar.length} details`);
  infoDiv.appendChild(makeMetaRow(topBar));
  relocateTitle();
}

/**
 * Logs what is being waited for, and calls fn again in a second.
 * @param {function()} fn The function to retry.
 * @param {string} what What hasn't appeared yet.
 * @return {boolean} Always false, so callers can `return retryLater(...)`.
 */
function retryLater(fn, what) {
  logX(`[.] Reddit Comments - Awaiting ${what}`);
  setTimeout(fn, 1000);
  return false;
}

/**
 * Sets a data-* attribute, if there is a value to set.
 * @param {!Element} el The element to mark.
 * @param {string} key The name after "data-", eg "author".
 * @param {?string} value The value; nothing is set if empty.
 */
function setDataAttr(el, key, value) {
  if (value) el.dataset[key] = value;
}

/**
 * Builds a table cell.
 * @param {!Node|string} content An element to move in, or text.
 * @param {string=} title Optional hover text.
 * @return {!HTMLTableCellElement} The new cell.
 */
function makeCell(content, title) {
  const td = document.createElement("td");
  td.append(content);
  if (title) td.title = title;
  return td;
}

/**
 * Builds the one-row table used for post and comment details.
 * @param {!Array<!HTMLTableCellElement>} cells The cells, in order.
 * @return {!HTMLTableElement} The new table.
 */
function makeMetaRow(cells) {
  const table = document.createElement("table");
  table.className = "metaTab";
  table
    .createTBody()
    .insertRow()
    .append(...cells);
  return table;
}

/**
 * Builds a range slider.
 * @param {{min: number, max: number, step: number, value: number}} opts
 *     The slider's limits and starting value.
 * @param {function(number)} onInput Called with the new value.
 * @return {!HTMLInputElement} The new slider.
 */
function makeRange({ min, max, step, value }, onInput) {
  const range = document.createElement("input");
  range.type = "range";
  Object.assign(range, { min, max, step, value });
  range.addEventListener("input", () => onInput(Number(range.value)));
  return range;
}

/**
 * Adds a link, showing its own URL, on a line of its own in contentDiv.
 * @param {string} href The link target.
 */
function appendLink(href) {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = a.href;
  contentDiv.append(a, document.createElement("br"));
}

/**
 * Adds a video (or player) to contentDiv, in a size-limiting wrapper.
 * @param {!Element} child The video or player element.
 */
function addVideo(child) {
  const pDiv = document.createElement("div");
  pDiv.className = "vidDiv";
  pDiv.appendChild(child);
  contentDiv.appendChild(pDiv);
}

/** Hides Reddit's own app, which keeps trying to show the original page. */
function hideApp() {
  const app = document.querySelector("shreddit-app");
  if (app) app.style.display = "none";
}

function relocateTitle() {
  const h1 = postEl.querySelector("h1");
  // Sometimes there appears to be no title? So only wait up to 10 seconds
  if (!h1 && waitingForTitle++ < 10) return retryLater(relocateTitle, "title");
  if (h1) infoDiv.appendChild(h1);
  relocatePostContent();
}

function relocatePostContent() {
  // Post content
  contentDiv = document.createElement("div");
  contentDiv.id = "contentDiv";
  newSpace.appendChild(contentDiv);
  searchForContent();
}

/**
 * Moves the post's main content into contentDiv, retrying each second until
 * it appears, then finishes the page with finalizeContentRelocation().
 * That runs exactly once, here; the relocate* helpers never call it.
 */
function searchForContent() {
  const type = postEl.getAttribute("post-type");
  // Use Reddit's declared post type first; probe for elements if that fails
  const found = relocateByType(postEl, type) || probeForContent(postEl);
  if (found !== true) {
    // Couldn't find anything (or I haven't coded other option yet)
    if (contentSearchCount++ <= 20) {
      return retryLater(searchForContent, `content for post type ${type}`);
    }
    // Some posts don't seem to have content? Only a title?
    // After 20 seconds give up, say so on the page, and carry on
    logX(`[3] Reddit Comments II - ?? Couldn't find content for: ${type}`);
    addContentNote(type);
  }
  finalizeContentRelocation();
  return true;
}

/**
 * Shows a note where the post's content would go, when none was found.
 * @param {?string} type The post-type attribute value.
 */
function addContentNote(type) {
  const note = document.createElement("div");
  note.className = "contentNote";
  if (knownPostTypes.includes(type)) {
    note.textContent = `No content found for post type '${type}'`;
  } else {
    note.textContent = `Unrecognized post content '${type || "(none)"}'`;
  }
  contentDiv.appendChild(note);
}

/**
 * Relocates content for the post types seen so far, using the shreddit-post
 * `post-type` attribute.
 * @param {!Element} post The shreddit-post element.
 * @param {?string} type The post-type attribute value.
 * @return {boolean} True if the primary content was handled.
 */
function relocateByType(post, type) {
  logX(`[3] Reddit Comments II - Post type: ${type}`);
  switch (type) {
    case "text":
      // finalizeContentRelocation() moves the text body (or the "removed"
      // banner) itself
      return !!post.querySelector(
        'shreddit-post-text-body, [slot="post-removed-banner"]'
      );
    case "video": {
      const player = post.querySelector("shreddit-player");
      return !!player && relocatePackagedVideo(player);
    }
    case "link":
      return relocateLink(post);
    default:
      // "image" and "gallery" are handled well by probeForContent()
      return false;
  }
}

/**
 * Looks for known content elements, for post types relocateByType() does
 * not cover or could not handle.
 * @param {!Element} post The shreddit-post element.
 * @return {boolean|string} True if handled, "wait" if content is still
 *     loading, false if nothing recognizable was found.
 */
function probeForContent(post) {
  const oneimg = document.getElementById("post-image");
  if (oneimg) {
    // The post has a single image (retry if its source isn't set yet)
    return relocateSingleImage(oneimg) || "wait";
  }
  const gcs = post.querySelector("gallery-carousel");
  if (gcs) {
    // Image gallery of 2+ images
    return relocateGallery(gcs);
  }
  const player = post.querySelector("shreddit-player");
  if (player) {
    // Video is primary content
    return relocateVideo(player) || "wait";
  }
  const lightbox = post.querySelector('[source="post_lightbox"]');
  if (lightbox && relocateLightbox(lightbox)) return true;

  const embed = post.querySelector("shreddit-embed");
  if (embed) return relocateEmbeded(embed) || "wait";

  const media = post.querySelector('[slot="post-media-container"]');
  if (media) return relocateAsIs(media);

  // Text-only posts: finalizeContentRelocation() moves the text
  if (post.querySelector("shreddit-post-text-body")) return true;
  return false;
}

/**
 * Removes common tracking parameters from an outside link.
 * @param {string} href The URL to clean.
 * @return {string} The URL without tracking parameters.
 */
function cleanUrl(href) {
  try {
    const url = new URL(href);
    const tracking = /^(utm_.*|s_campaign|fbclid|gclid|mc_cid|mc_eid)$/;
    for (const key of [...url.searchParams.keys()]) {
      if (tracking.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch (e) {
    return href;
  }
}

/**
 * Shows a link post: its thumbnail (linked to the article) if there is one,
 * otherwise just the cleaned article link.
 * @param {!Element} post The shreddit-post element.
 * @return {boolean} True if handled.
 */
function relocateLink(post) {
  const img = document.getElementById("post-image");
  if (img && relocateSingleImage(img)) return true;
  const href = post.getAttribute("content-href");
  if (!href) return false;
  appendLink(cleanUrl(href));
  return true;
}

function finalizeContentRelocation() {
  relocatePostText();
  clearPost();
  relocateComments();
  return true;
}

/**
 * Finds the best source for an image: the largest srcset entry (or lazy
 * srcset), falling back to its src (or lazy src).
 * @param {!HTMLImageElement} img The image.
 * @return {?string} The image URL, or null if there is none.
 */
function largestSourceSet(img) {
  const srcset = img.srcset || img.getAttribute("data-lazy-srcset");
  return (
    (srcset && lrgSrcMthd(srcset)) ||
    img.src ||
    img.getAttribute("data-lazy-src")
  );
}

function lrgSrcMthd(srcset) {
  // Disassembles srcset to find largest image
  return [...srcset.matchAll(/(\S+)\s+(\d+)w/g)].reduce(
    (largest, [, url, width]) =>
      Number(width) > largest.width ? { url, width: Number(width) } : largest,
    { url: null, width: -Infinity }
  ).url;
}

function relocateGallery(gc) {
  logX("[3] Reddit Comments II - Content type: Image gallery");
  // A slider to control the size of the tiles
  const range = makeRange(
    { min: 200, max: 600, step: 50, value: 200 },
    resizeTiles
  );
  // The gallery container
  const div = document.createElement("div");
  div.id = "newGallery";
  // Each individual picture. Build the tiles before adding anything to the
  // page, so a gallery whose images haven't loaded yet can be retried.
  const tiles = [];
  for (const el of gc.querySelectorAll("img")) {
    if (!el.classList.contains("absolute")) continue;
    const src = largestSourceSet(el);
    if (!src) continue;
    const tile = document.createElement("div");
    tile.className = "tile tilesz";
    const imgA = document.createElement("a");
    imgA.href = src;
    imgA.className = "tile tilesz";
    const image = document.createElement("img");
    image.src = src;
    image.alt = "Image " + (tiles.length + 1);
    //image.loading = "lazy";
    tile.appendChild(imgA);
    imgA.appendChild(image);
    tiles.push(tile);
  }
  if (tiles.length === 0) {
    logX("[.] Reddit Comments II - Awaiting gallery images");
    return false;
  }
  div.append(...tiles);
  contentDiv.append(range, div);
  return true;
}

function relocateAsIs(el) {
  // Just move the object as it is
  logX(`[3] Reddit Comments II - Fixed content in ${el.tagName}`);
  contentDiv.appendChild(el);
  return true;
}

function relocateEmbeded(embed) {
  const sroot = embed.shadowRoot;
  if (!sroot) return false;
  const iframe = sroot.querySelector("iframe");
  if (!iframe) {
    logX("[.] Reddit Comments II - Awaiting iframe content");
    return false;
  }
  contentDiv.appendChild(iframe);
  return true;
}

function relocateVideo(player) {
  const pSroot = player.shadowRoot;
  if (!pSroot) return false;
  const vid = pSroot.querySelector("video");
  if (!vid) {
    logX("[.] Reddit Comments II - Awaiting video content");
    return false;
  }
  const src = vid.src;
  if (!src) {
    logX("[.] Reddit Comments II - Awaiting video source");
    return false;
  }
  if (src.startsWith("blob:")) {
    // Not sure what this is, but I've repeatedly failed to reloacte
    // this as a "plain" video. Give up and stuff the Reddit player in
    logX("[3] Reddit Comments II - Adding full Reddit video player");
    addVideo(player);
    // Slam in some explicit styles, since our CSS won't pass the shadow root
    //vid.style.setProperty("max-width", "600px", "important");
    //vid.style.setProperty("max-height", "600px", "important");
    vid.style.setProperty("width", "auto", "important");
    //vid.style.setProperty("height", "auto", "important");
    vid.style.setProperty("object-fit", "contain", "important");
    vid.style.setProperty("display", "block", "important");
  } else {
    logX("[3] Reddit Comments II - Content type: Video");
    // Relocating the original video didn't work at all
    // We'll make a new, clean video tag and just move the source over
    addVideo(makeVideoTag(src, null));
  }
  return true;
}

/**
 * Builds a plain video element.
 * @param {string} src The video file URL.
 * @param {?string} poster Optional preview image URL.
 * @return {!HTMLVideoElement} The new video element.
 */
function makeVideoTag(src, poster) {
  const newVid = document.createElement("video");
  newVid.controls = true;
  newVid.muted = true;
  newVid.preload = "auto";
  newVid.width = 640;
  if (poster) newVid.poster = poster;
  const vidSrc = document.createElement("source");
  vidSrc.src = src;
  newVid.appendChild(vidSrc);
  return newVid;
}

/**
 * Shows a Reddit-hosted video as a plain video tag, using the MP4 files
 * listed in the player's `packaged-media-json` attribute. This works
 * without waiting for the player's shadow root.
 * @param {!Element} player The shreddit-player element.
 * @return {boolean} True if a video was added.
 */
function relocatePackagedVideo(player) {
  const json = player.getAttribute("packaged-media-json");
  if (!json) return false;
  let perms;
  try {
    perms = JSON.parse(json).playbackMp4s.permutations;
  } catch (e) {
    logX("[x] Reddit Comments II - Unreadable packaged-media-json");
    return false;
  }
  if (!perms || perms.length === 0) return false;
  // Pick the highest resolution
  const best = perms.reduce((a, b) =>
    b.source.dimensions.height > a.source.dimensions.height ? b : a
  );
  logX("[3] Reddit Comments II - Content type: Packaged video");
  addVideo(makeVideoTag(best.source.url, player.getAttribute("poster")));
  return true;
}

function relocateLightbox(lightbox) {
  if (!lightbox) return false;
  logX("[3] Reddit Comments II - Content type: Basic Lightbox");
  contentDiv.appendChild(lightbox);
  return true;
}

function removeNode(el) {
  if (!el) return false;
  el.remove();
  logX(`[-] Removed node: ${el.tagName}`);
  return true;
}

function clearPost() {
  logX(`[-] Removing original post: ${postEl.tagName}`);
  removeNode(postEl);
  removeNode(document.querySelector("comment-body-header"));
  hideApp();
}

function relocateSingleImage(img) {
  const src = largestSourceSet(img);
  if (!src) {
    logX("[x] Reddit Comments II - Failed to resolve Single Image");
    return false;
  }
  logX("[3] Reddit Comments II - Content type: Single Image");
  const imgA = document.createElement("a");
  imgA.href = src;

  // Check if there's an external link associated with the image, too
  const par = img.parentNode;
  if (par.tagName === "A") {
    logX(`[+] Found associated link: ${par}`);
    const href = par.href ? cleanUrl(par.href) : "";
    if (href && !href.includes("reddit")) {
      // Make a new anchor to strip any sillyness from original link
      logX(`[+] Including hyperlink: ${href}`);
      appendLink(href);
      // Also set the image hyperlink to the external source
      imgA.href = href;
    }
  }

  contentDiv.appendChild(imgA);
  const newImg = document.createElement("img");
  newImg.src = src;
  Object.assign(newImg.style, {
    objectFit: "contain",
    maxWidth: "600px",
    maxHeight: "600px"
  });
  imgA.appendChild(newImg);
  return true;
}

function relocatePostText() {
  const text = postEl.querySelector("shreddit-post-text-body");
  if (text) {
    logX("[4] Text block relocated");
    // Check if the content is inside a blured box
    let using = text;
    const blur = text.querySelector("shreddit-blurred-container");
    if (blur) {
      logX("[5] Blurred block identified");
      blur.style.display = "block";
      using = blur.querySelector('[slot="revealed"]') || blur;
    }
    contentDiv.appendChild(using);
    using.style.maxWidth = "800px";
    return true;
  }
  // Treat a removed post like simple text
  const removed = postEl.querySelector('[slot="post-removed-banner"]');
  if (removed) {
    logX("[5] Post identified as removed");
    contentDiv.appendChild(removed);
    contentDiv.style.maxWidth = "800px";
    return true;
  }
  return false;
}

function relocateComments() {
  commentDiv = document.createElement("div");
  contentDiv.appendChild(commentDiv);
  const range = makeRange(
    { min: 10, max: 100, step: 10, value: 10 },
    filterComments
  );
  range.id = comRangeFilter;
  const rangeNote = document.createElement("span");
  rangeNote.className = "rangeNote";
  commentDiv.append(range, rangeNote);
  // Holds Reddit's "load more comments" element below our comments
  moreDiv = document.createElement("div");
  moreDiv.id = "moreDiv";
  contentDiv.appendChild(moreDiv);
  // Rescan whenever anything is added to the page: comments arrive with the
  // page, from the "load more comments" element, and from "more replies"
  new MutationObserver(scheduleScan).observe(document.body, {
    childList: true,
    subtree: true
  });
  scanComments();
}

/**
 * Wraps a function so that any number of calls within a short time run it
 * once, at the end of that time.
 * @param {function()} fn The function to run.
 * @param {number} ms How long to wait, in milliseconds.
 * @return {function()} Call this to schedule a run.
 */
function batchCalls(fn, ms) {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      fn();
    }, ms);
  };
}

function filterComments() {
  // Function supporting slider on New Reddit pages
  const range = document.getElementById(comRangeFilter);
  if (!range) return -1;
  const x = Number(range.value);
  if (!x) return -1;
  coms.sort((a, b) => b.score - a.score);
  const numCom = coms.length;
  // At least 10, but never more than there are
  const cutoff = Math.min(Math.max(Math.round((numCom * x) / 100), 10), numCom);
  coms.forEach(({ el }, i) => {
    el.style.display = i >= cutoff ? "none" : "";
  });
  range.nextElementSibling.textContent = `Showing top ${cutoff} of ${numCom} comments`;
  return cutoff;
}

/**
 * One pass over the page: relocates any comments not yet handled, keeps
 * Reddit's "load more comments" element visible, and hides Reddit's app.
 */
function scanComments() {
  // Search the whole document, not just the comment tree: comments loaded
  // by the "more" element arrive inside moreDiv
  const found = document.querySelectorAll("shreddit-comment");
  let moved = 0;
  for (const com of found) {
    if (moveOneComment(com)) moved++;
  }
  if (moved > 0) {
    logX(
      `[+] Reddit Comments - Relocated ${moved} of ${found.length} comments`
    );
    filterComments();
  }
  // Reddit loads the next batch of comments when this element scrolls into
  // view, which never happens while the app is hidden. Show it below ours.
  const more = document.getElementById("top-level-more-comments-partial");
  if (more && moreDiv && !moreDiv.contains(more)) {
    logX("[+] Reddit Comments - Moved 'more comments' loader into view");
    moreDiv.appendChild(more);
  }
  // The comment block keeps popping back. So we'll hide the whole app at this point
  hideApp();
  // Remove warning about recaptcha. Never consider our own newSpace, which
  // holds every relocated comment and could mention reCAPTCHA itself.
  const allDivs = document.body.querySelectorAll(":scope > div");
  const lastDiv = allDivs[allDivs.length - 1];
  if (
    lastDiv &&
    lastDiv !== newSpace &&
    lastDiv.textContent.includes("reCAPTCHA")
  ) {
    // Shows up after some delay, so look for it here, inside timeout recursion
    removeNode(lastDiv);
  }
}

function moveOneComment(com) {
  if (!com || doneComs.has(com)) return false;

  const comID = com.getAttribute("thingid");
  if (comLookup.has(comID)) {
    // A relocated DIV was already made for this ID
    // This shouldn't happen, but I think some comments may be
    // re-loading into the DOM? Hide it, but don't count it as moved.
    markDone(com);
    return false;
  }
  // The outer div will be used for nesting replies
  const comOuter = document.createElement("div");
  comOuter.className = "newCom";
  comLookup.set(comID, comOuter);
  // The div inside it will have content for this specific comment
  const comDiv = document.createElement("div");
  comOuter.appendChild(comDiv);

  // Small table to hold information about poster
  const cells = [];

  // Upvotes
  const val = com.getAttribute("score");
  const ptInfo = scoreToStyle(val);
  const numTD = makeCell(val || "?", "Score");
  applyStyle(ptInfo.style, numTD);
  cells.push(numTD);
  coms.push({ el: comDiv, score: ptInfo.value });

  // Author
  const authName = com.getAttribute("author");
  const auth = com.querySelector('[noun="comment_author"]');
  const authTD = makeCell(auth || authName || "?");
  // Highlight OP
  if (authName && authName === opAuthor) authTD.className = "opauthor";
  cells.push(authTD);
  // Lets the div[data-author] rules in Reddit.user.css match this comment
  setDataAttr(comDiv, "author", authName);

  // Posting date (some comments, eg deleted ones, may have none)
  const dt = com.querySelector("faceplate-timeago");
  if (dt) cells.push(makeCell(dt));

  // Replies not loaded yet ("N more replies")
  const moreReplies = findMoreReplies(com);
  if (moreReplies) {
    const td = makeCell(moreReplies, "Load more replies");
    td.className = "moreReplies";
    cells.push(td);
  }
  comDiv.appendChild(makeMetaRow(cells));

  // Get the actual comment body
  const bodDiv = document.createElement("div");
  bodDiv.className = "commentBody";
  comDiv.appendChild(bodDiv);
  const comVal = com.querySelector('[slot="comment"]');
  if (comVal) {
    const kid1 = comVal.firstElementChild;
    if (kid1) {
      // Looks like there's an intermediate div? Let's ignore that
      // and grab everything inside it
      while (kid1.firstChild) {
        bodDiv.appendChild(kid1.firstChild);
      }
    }
  } else {
    logX(`[x] Reddit Comments - Failed to identify comment text: ${comID}`);
  }

  // Where should we attach this comment? Does it have a parent?
  let par = commentDiv;
  const parID = com.getAttribute("parentid");
  if (parID) {
    // A parent is mentioned. It should already have been dealt with
    if (comLookup.has(parID)) {
      par = comLookup.get(parID);
    } else {
      logX(
        `[x] Reddit Comments - Comment ${comID} could not find parent ${parID}`
      );
    }
  }
  par.appendChild(comOuter);
  markDone(com);
  return true;
}

/**
 * Finds a comment's own "N more replies" loader. It sits inside the comment
 * whose replies it loads; replies nested inside have their own, so skip
 * those.
 *
 * The loader itself is moved into our layout, rather than copied or clicked
 * from a hidden copy, so it keeps Reddit's own click handling. When clicked
 * it fetches the replies and puts them where it is; the MutationObserver in
 * relocateComments() then files them under this comment.
 * @param {!Element} com The shreddit-comment element.
 * @return {?Element} The faceplate-partial loader, or null.
 */
function findMoreReplies(com) {
  const loaders = com.querySelectorAll(
    'faceplate-partial.more-comments-partial[loading="action"]'
  );
  for (const el of loaders) {
    if (el.parentElement.closest("shreddit-comment") === com) return el;
  }
  return null;
}

/**
 * Records an original comment as handled and hides it.
 * @param {!Element} com The shreddit-comment element.
 */
function markDone(com) {
  doneComs.add(com);
  com.style.display = "none";
}

/* -------------------------------------------------------------------
 * Ledger: listing pages as a table-like list, one row per post
 * - Front page (New layout), in both of Reddit's views (Card and Compact).
 *   Reddit's feed stays in the page with its posts hidden, so its loader
 *   sits just below the last row and still fetches more posts when
 *   scrolled into view.
 * - Subreddit pages (Old layout), which are static: the rows are built
 *   once, with Reddit's prev and next links below them.
 * -------------------------------------------------------------------
 */

// Post IDs that already have a row. Reddit sometimes adds a post it has
// already shown to the feed again.
const ledgerIds = new Set();
// shreddit-post elements already looked at
const donePosts = new WeakSet();
// Active filters: hide posts older than `age` (a fraction of the age scale)
// and posts with an upvote ratio below `up`
const ledgerFilters = { age: Infinity, up: -Infinity };
// Column sort, once a header is clicked: row dataset key, and 1 or -1
const ledgerSort = { key: null, dir: 1 };
// Columns sorted as text rather than numbers
const ledgerTextKeys = ["sortTitle", "sortSub", "sortAuthor"];
// Hours spanned by the age colors: the Top time range (see pageRange)
let ledgerAgeHours = 24;
// Hours in each Top time range, from the "t" URL parameter
const topRangeHours = {
  hour: 1,
  day: 24,
  week: 24 * 7,
  month: 24 * 30,
  year: 24 * 365,
  all: 24 * 365
};
// Old layout time range menu text, for each "t" value
const oldRangeNames = {
  "past hour": "hour",
  "past 24 hours": "day",
  "past week": "week",
  "past month": "month",
  "past year": "year",
  "all time": "all"
};
// Upvote ratio at the far (yellow) end of the Up% colors
const upMin = 0.7;
// Up% colors: the score tier colors purple, lime and yellow
const upColors = [
  [128, 0, 128],
  [0, 255, 0],
  [255, 255, 0]
];
// Row height slider: from very dense to tall enough to see thumbnails well
const rowHeightKey = "redditLedgerRowHeight";
const rowHeightRange = { min: 34, max: 124, step: 2, value: 62 };
// Sort orders for the front page, if Reddit's own sort menu isn't found
const feedSorts = ["best", "hot", "new", "top", "rising"];
// Sort orders for subreddit pages
const listingSorts = ["hot", "new", "rising", "controversial", "top"];
// Columns: header label, sort key, classes, and grid width. A column with
// `hideWith` is left out while the ledger root has that class (see
// updateLedgerColumns).
const ledgerColumns = [
  { label: "Score", key: "score", cls: "ldgR", width: "58px" },
  { label: "Coms", key: "comments", cls: "ldgR", width: "50px" },
  {
    label: "Up%",
    key: "ratio",
    cls: "ldgR ldgColUp",
    width: "42px",
    hideWith: "ldgNoUp"
  },
  { label: "Age", key: "age", cls: "ldgR", width: "42px" },
  {
    label: "Subreddit",
    key: "sortSub",
    cls: "ldgR ldgColSub",
    width: "130px",
    hideWith: "ldgNoSub"
  },
  { label: "", key: null, cls: "", width: "calc(var(--ldgThumbW) + 6px)" },
  { label: "Title", key: "sortTitle", cls: "", width: "minmax(0, 1fr)" },
  { label: "Author", key: "sortAuthor", cls: "", width: "140px" }
];
// The ledger's parts, once built
const ledger = { root: null, bar: null, hdr: null, rows: null };
// What the page is: set by startLedger() or startListingLedger(). Holds
// name (shown in the bar), sorts (choices for the sort drop-down: label,
// href, selected), showRange (whether to offer Top's time ranges) and
// range (the current "t" value, or "").
let ledgerPage = null;
const scheduleFeedScan = batchCalls(scanFeed, 200);

/** Waits for Reddit's feed, then builds the ledger and keeps it filled. */
function startLedger() {
  const feed = document.querySelector("shreddit-feed");
  if (!feed) return retryLater(startLedger, "shreddit-feed");
  if (!feed.querySelector("shreddit-post")) {
    return retryLater(startLedger, "feed posts");
  }
  const sub = window.location.pathname.match(/^\/r\/([^/]+)/);
  let name = "Front page";
  if (sub && sub[1].toLowerCase() !== "popular") name = "r/" + sub[1];
  ledgerPage = {
    name,
    sorts: feedSortChoices(),
    showRange: /\/top\/?$/.test(window.location.pathname),
    range: pageRange()
  };
  ledgerAgeHours = topRangeHours[ledgerPage.range] || topRangeHours.day;
  logX(`[1] Reddit Comments - Building ledger, age scale ${ledgerAgeHours}h`);
  // Hide Reddit's posts and add our rows in one go, so the feed's loader
  // never shows at the top of the page and loads posts too early
  // Everything beside the feed on its way up (subreddit banner, header,
  // tabs) goes too
  setLedgerStyles(`
    reddit-header-large, #left-sidebar-container, #right-sidebar-container,
    #subgrid-container > :not(:has(shreddit-feed)),
    main#main-content > :not(:has(shreddit-feed)),
    shreddit-feed > :not(faceplate-partial)`);
  buildLedger();
  scanFeed();
  // New posts arrive as Reddit's loader fetches them
  new MutationObserver(scheduleFeedScan).observe(document.body, {
    childList: true,
    subtree: true
  });
  return true;
}

/**
 * Builds the ledger for an Old layout subreddit page, replacing the page.
 * The page is static: every post is already in it.
 */
function startListingLedger() {
  ledgerPage = listingPageInfo();
  ledgerAgeHours = topRangeHours.day;
  if (ledgerPage.showRange) {
    ledgerAgeHours = topRangeHours[ledgerPage.range] || topRangeHours.day;
  }
  logX(`[1] Reddit Comments - Building ledger, age scale ${ledgerAgeHours}h`);
  setLedgerStyles("body > :not(#ldgRoot)");
  buildLedger();
  let added = 0;
  for (const thing of document.querySelectorAll("#siteTable > .thing.link")) {
    // Ads
    if (thing.dataset.promoted === "true") continue;
    if (addLedgerRow(postFromThing(thing))) added++;
  }
  ledger.root.appendChild(buildPageLinks());
  logX(`[+] Reddit Comments - ${added} rows`);
  updateLedgerColumns();
  applyLedgerFilters();
}

/**
 * Describes an Old layout subreddit page for the ledger bar: its name, its
 * sort orders, and its time range.
 * @return {!Object} The page details (see ledgerPage).
 */
function listingPageInfo() {
  const [, spec, pathSort] =
    window.location.pathname.match(/^\/r\/([^/]+)\/?([a-z]*)/) || [];
  // One name, even if given twice
  const names = [];
  for (const n of spec.split("+")) {
    const seen = names.some((x) => x.toLowerCase() === n.toLowerCase());
    if (n && !seen) names.push(n);
  }
  const base = names.length === 1 ? `${names[0]}+${names[0]}` : spec;
  let sort = "hot";
  if (listingSorts.includes(pathSort)) sort = pathSort;
  const sorts = listingSorts.map((s) => ({
    label: s[0].toUpperCase() + s.slice(1),
    href: s === "hot" ? `/r/${base}/` : `/r/${base}/${s}/`,
    selected: s === sort
  }));
  return {
    name: names.map((n) => "r/" + n).join(" + "),
    sorts,
    showRange: sort === "top" || sort === "controversial",
    range: pageRange()
  };
}

/**
 * The listing's time range: the "t" URL parameter, else (Old layout) the
 * range selected in Reddit's "links from:" menu.
 * @return {string} A topRangeHours key, or "" if none is set.
 */
function pageRange() {
  const param = new URLSearchParams(window.location.search).get("t") || "";
  if (topRangeHours[param.toLowerCase()]) return param.toLowerCase();
  const sel = document.querySelector(".menuarea .dropdown.lightdrop .selected");
  if (!sel) return "";
  return oldRangeNames[sel.textContent.trim().toLowerCase()] || "";
}

/**
 * Builds the row of prev and next links below an Old layout listing, from
 * Reddit's own, with the subreddit name doubled when it names only one.
 * @return {!HTMLDivElement} The row (empty on a single page).
 */
function buildPageLinks() {
  const nav = document.createElement("div");
  nav.id = "ldgPages";
  const links = [
    [".prev-button a", "‹ prev"],
    [".next-button a", "next ›"]
  ];
  for (const [sel, text] of links) {
    const a = document.querySelector(".nav-buttons " + sel);
    if (!a) continue;
    const link = makeLink(doubleSubUrl(a.href), text);
    link.className = "ldgPage";
    nav.appendChild(link);
  }
  return nav;
}

/** Builds the (empty) ledger at the top of the page. */
function buildLedger() {
  ledger.root = document.createElement("div");
  ledger.root.id = "ldgRoot";
  ledger.bar = buildLedgerBar();
  ledger.hdr = buildLedgerHeader();
  ledger.rows = document.createElement("div");
  ledger.rows.id = "ldgRows";
  ledger.root.append(ledger.bar, ledger.hdr, ledger.rows);
  document.body.insertBefore(ledger.root, document.body.firstChild);
  setRowHeight(savedRowHeight());
  placeLedgerHeader();
  window.addEventListener("resize", placeLedgerHeader);
}

/** Keeps the sticky column header just below the (sticky) control bar. */
function placeLedgerHeader() {
  ledger.hdr.style.top = ledger.bar.offsetHeight + "px";
}

/**
 * Builds the control bar: age and Up% filters, row height, post count,
 * reset button, and Tor button.
 * @return {!HTMLDivElement} The bar.
 */
function buildLedgerBar() {
  const bar = document.createElement("div");
  bar.id = "ldgBar";
  const name = document.createElement("span");
  name.className = "ldgName";
  name.textContent = ledgerPage.name;

  const ageLegend = makeLegend(
    "now",
    (frac) => gradStyle(frac),
    fmtAge(ledgerAgeHours) + "+",
    (frac) => `Hide posts older than ${fmtAge(frac * ledgerAgeHours)}`,
    (frac) => {
      ledgerFilters.age = frac;
      applyLedgerFilters();
    }
  );
  const upLegend = makeLegend(
    "Up% 100",
    (frac) => gradStyle(frac, upColors),
    `${Math.round(upMin * 100)}-`,
    (frac) => `Hide posts below ${Math.round(100 * fracToRatio(frac))}% up`,
    (frac) => {
      if (frac === Infinity) {
        ledgerFilters.up = -Infinity;
      } else {
        ledgerFilters.up = fracToRatio(frac);
      }
      applyLedgerFilters();
    }
  );
  upLegend.classList.add("ldgColUp");

  // Row height: a wedge-shaped slider, narrow on the left
  const range = makeRange(rowHeightRange, setRowHeight);
  range.id = "ldgHeight";
  range.className = "ldgWedge";
  range.value = savedRowHeight();
  const height = document.createElement("span");
  height.className = "ldgGroup";
  height.title = "Row height";
  height.append("↕", range);

  const note = document.createElement("span");
  note.id = "ldgNote";
  const reset = document.createElement("button");
  reset.id = "ldgReset";
  reset.type = "button";
  reset.textContent = "Reset filters";
  reset.addEventListener("click", resetLedgerFilters);
  const tor = makeTorButton();
  tor.classList.add("ldgTor");

  bar.append(name, buildSortSelect(ledgerPage.sorts));
  if (ledgerPage.showRange) bar.append(buildRangeSelect());
  bar.append(ageLegend, upLegend, height);
  bar.append(note, reset, tor);
  return bar;
}

/**
 * Builds a drop-down of Top's time ranges (hour to all). Picking one loads
 * the first page of this listing with that range in the "t" URL parameter,
 * which also sets the age scale (see pageRange).
 * @return {!HTMLSelectElement} The drop-down.
 */
function buildRangeSelect() {
  const url = new URL(window.location.href);
  const current = ledgerPage.range || "day";
  const select = document.createElement("select");
  select.id = "ldgRange";
  select.className = "ldgSelect";
  select.title = "Top posts of the past...";
  for (const range of Object.keys(topRangeHours)) {
    const opt = document.createElement("option");
    opt.value = range;
    opt.textContent = range[0].toUpperCase() + range.slice(1);
    opt.selected = range === current;
    select.appendChild(opt);
  }
  select.addEventListener("change", () => {
    // Back to the first page (Old layout paging parameters)
    for (const key of ["count", "after", "before"]) {
      url.searchParams.delete(key);
    }
    url.searchParams.set("t", select.value);
    window.location.href = url.href;
  });
  return select;
}

/**
 * The feed's sort orders (Best, Hot, New...), taken from Reddit's own sort
 * menu. Works for the front page and for New layout subreddit pages.
 * @return {!Array<{label: string, href: string, selected: boolean}>} The
 *     choices.
 */
function feedSortChoices() {
  let choices = [];
  // The sort named in the address (eg /r/popular/top/), if any, decides
  // which choice is shown as current
  const [, base, pathSort] =
    window.location.pathname.match(/^\/r\/([^/]+)\/([a-z]+)?/) || [];
  const menu = document.querySelector(
    'shreddit-sort-dropdown[sort-event="feed-sort-change"]'
  );
  if (menu) {
    for (const data of menu.querySelectorAll("data")) {
      const a = data.querySelector("a[href]");
      if (!a) continue;
      let selected = !!data.querySelector("[rpl-selected]");
      if (pathSort) selected = a.pathname.includes(`/${pathSort}`);
      choices.push({ label: a.textContent.trim(), href: a.href, selected });
    }
  }
  if (choices.length === 0) {
    choices = feedSorts.map((sort) => ({
      label: sort[0].toUpperCase() + sort.slice(1),
      href: `/r/${base || "popular"}/${sort}/`,
      selected: sort === pathSort
    }));
  }
  return choices;
}

/**
 * Builds the sort drop-down. Picking a sort loads that page.
 * @param {!Array<{label: string, href: string, selected: boolean}>} choices
 *     The sort orders.
 * @return {!HTMLSelectElement} The drop-down.
 */
function buildSortSelect(choices) {
  const select = document.createElement("select");
  select.id = "ldgSort";
  select.className = "ldgSelect";
  select.title = "Sort posts by";
  for (const { label, href, selected } of choices) {
    const opt = document.createElement("option");
    opt.value = href;
    opt.textContent = label;
    opt.selected = selected;
    select.appendChild(opt);
  }
  select.addEventListener("change", () => {
    window.location.href = select.value;
  });
  return select;
}

/**
 * Builds a clickable color strip used as a filter.
 * @param {string} startText Label at the left end.
 * @param {function(number): string} colorAt Color for a fraction (0-1).
 * @param {string} endText Label at the right end; clicking it clears the
 *     filter.
 * @param {function(number): string} tipFor Hover text for a fraction.
 * @param {function(number)} onPick Called with the clicked fraction, or with
 *     Infinity when the end label is clicked.
 * @return {!HTMLSpanElement} The strip, with its labels.
 */
function makeLegend(startText, colorAt, endText, tipFor, onPick) {
  const legend = document.createElement("span");
  legend.className = "ldgLegend";
  const strip = document.createElement("span");
  strip.className = "ldgStrip";
  const mark = (seg) => {
    for (const s of strip.children) s.classList.remove("ldgCut");
    if (seg) seg.classList.add("ldgCut");
  };
  const segments = 24;
  /* jshint loopfunc: true */
  for (let j = 0; j <= segments; j++) {
    const frac = j / segments;
    const seg = document.createElement("span");
    seg.style.backgroundColor = colorAt(frac);
    seg.title = tipFor(frac);
    seg.addEventListener("click", () => {
      mark(seg);
      onPick(frac);
    });
    strip.appendChild(seg);
  }
  const end = document.createElement("span");
  end.className = "ldgEnd";
  end.title = "Show all";
  end.textContent = endText;
  end.addEventListener("click", () => {
    mark(null);
    onPick(Infinity);
  });
  legend.append(startText, strip, end);
  return legend;
}

/**
 * Builds the column header; clicking a column sorts by it.
 * @return {!HTMLDivElement} The header.
 */
function buildLedgerHeader() {
  const hdr = document.createElement("div");
  hdr.id = "ldgHdr";
  /* jshint loopfunc: true */
  for (const { label, key, cls } of ledgerColumns) {
    const col = document.createElement("div");
    col.className = cls;
    col.textContent = label;
    if (key) {
      col.title = "Sort";
      col.addEventListener("click", () => sortLedger(key, true));
    }
    hdr.appendChild(col);
  }
  return hdr;
}

/**
 * Leaves out the Subreddit column when every row is from one subreddit, and
 * the Up% column (and its filter) when no row has an upvote ratio (Old
 * layout listings don't give one).
 */
function updateLedgerColumns() {
  const rows = [...ledger.rows.children];
  const subs = new Set(rows.map((row) => row.dataset.sortSub));
  const anyRatio = rows.some((row) => !isNaN(parseFloat(row.dataset.ratio)));
  ledger.root.classList.toggle("ldgNoSub", subs.size <= 1);
  ledger.root.classList.toggle("ldgNoUp", !anyRatio);
  const widths = ledgerColumns
    .filter((col) => !ledger.root.classList.contains(col.hideWith))
    .map((col) => col.width);
  ledger.root.style.setProperty("--ldgCols", widths.join(" "));
}

/**
 * Adds a row for every post in the feed that doesn't have one yet.
 */
function scanFeed() {
  let added = 0;
  let repeats = 0;
  for (const post of document.querySelectorAll("shreddit-feed shreddit-post")) {
    if (donePosts.has(post)) continue;
    donePosts.add(post);
    const info = postFromShreddit(post);
    if (!info.id) continue;
    if (addLedgerRow(info)) {
      added++;
    } else {
      repeats++;
    }
  }
  if (repeats > 0) {
    logX(`[-] Reddit Comments - Skipped ${repeats} posts already shown`);
  }
  if (added === 0) return;
  logX(`[+] Reddit Comments - ${added} new rows, ${ledgerIds.size} in all`);
  if (ledgerSort.key) sortLedger(ledgerSort.key, false);
  updateLedgerColumns();
  applyLedgerFilters();
}

/**
 * Adds a post's row, unless the post already has one.
 * @param {!Object} info The post (see postFromShreddit).
 * @return {boolean} True if a row was added.
 */
function addLedgerRow(info) {
  if (ledgerIds.has(info.id)) return false;
  ledgerIds.add(info.id);
  ledger.rows.appendChild(buildLedgerRow(info));
  return true;
}

/**
 * Reads what the ledger shows from a New layout post.
 * @param {!Element} post The shreddit-post element.
 * @return {!Object} The post: id, score, coms, ratio (NaN if unknown),
 *     hours (age), title, sub, author, domain, permalink, contentHref,
 *     type (as in post-type), thumb (image URL or null), flair, and tags
 *     (eg ["spoiler"]).
 */
function postFromShreddit(post) {
  const attr = (key) => post.getAttribute(key) || "";
  const tags = [];
  if (post.hasAttribute("spoiler")) tags.push("spoiler");
  const flair = post.querySelector("shreddit-post-flair");
  return {
    id: attr("id") || attr("permalink"),
    score: Number(attr("score")) || 0,
    coms: Number(attr("comment-count")) || 0,
    ratio: parseFloat(attr("upvote-ratio")),
    hours: postAgeHours(attr("created-timestamp")),
    title: attr("post-title"),
    sub: attr("subreddit-name"),
    author: attr("author"),
    domain: attr("domain"),
    permalink: attr("permalink"),
    contentHref: attr("content-href"),
    type: attr("post-type"),
    thumb: postThumbnail(post),
    flair: flair ? flair.textContent.replace(/\s+/g, " ").trim() : "",
    tags
  };
}

/**
 * Reads what the ledger shows from an Old layout post, mostly from its
 * data-* attributes. The Old layout has no upvote ratio.
 * @param {!HTMLDivElement} thing The post's div.thing.
 * @return {!Object} The post (see postFromShreddit).
 */
function postFromThing(thing) {
  const d = thing.dataset;
  const titleLink = thing.querySelector("a.title");
  const img = thing.querySelector("a.thumbnail img");
  const flair = thing.querySelector(".linkflairlabel");
  const tags = [];
  if (thing.classList.contains("stickied")) tags.push("pinned");
  if (d.nsfw === "true") tags.push("nsfw");
  if (d.spoiler === "true") tags.push("spoiler");
  let contentHref = "";
  if (d.url) contentHref = new URL(d.url, window.location.origin).href;
  return {
    id: d.fullname || d.permalink,
    score: Number(d.score) || 0,
    coms: Number(d.commentsCount) || 0,
    ratio: NaN,
    hours: (Date.now() - Number(d.timestamp)) / 3.6e6,
    title: titleLink ? titleLink.textContent.trim() : "",
    sub: d.subreddit || "",
    author: d.author || "",
    domain: d.domain || "",
    permalink: d.permalink || "",
    contentHref,
    type: thingType(d),
    thumb: img ? img.src : null,
    flair: flair ? flair.textContent.trim() : "",
    tags
  };
}

/**
 * Works out an Old layout post's type, named as in post-type.
 * @param {!DOMStringMap} d The post's dataset.
 * @return {string} The type.
 */
function thingType(d) {
  const domain = d.domain || "";
  if (d.isGallery === "true") return "gallery";
  if (/^self\./.test(domain)) return "text";
  if (domain === "v.redd.it") return "video";
  if (domain === "i.redd.it") {
    return /\.gif/.test(d.url || "") ? "gif" : "image";
  }
  if (d.crosspostRootTitle) return "crosspost";
  return "link";
}

/**
 * Builds the ledger row for one post. The row is a div carrying
 * data-subreddit, data-author and data-domain, so the masking rules in
 * Reddit.user.css can hide it.
 * @param {!Object} info The post (see postFromShreddit).
 * @return {!HTMLDivElement} The row.
 */
function buildLedgerRow(info) {
  const { score, coms, ratio, hours, sub, author, domain } = info;
  const title = info.title || "(no title)";
  const comUrl = commentsUrl(info.permalink);

  const row = document.createElement("div");
  row.className = "ldgRow";
  setDataAttr(row, "subreddit", sub);
  setDataAttr(row, "author", author);
  setDataAttr(row, "domain", domain);
  Object.assign(row.dataset, {
    score,
    comments: coms,
    ratio,
    age: hours,
    ageFrac: hours / ledgerAgeHours,
    sortTitle: title.toLowerCase(),
    sortSub: sub.toLowerCase(),
    sortAuthor: author.toLowerCase()
  });

  // Score, comments, Up%, age
  const comLink = makeLink(comUrl, fmtNum(coms));
  comLink.title = `${coms.toLocaleString()} comments`;
  let up = "?";
  if (!isNaN(ratio)) up = String(Math.round(ratio * 100));
  const upCell = ledgerCell(up, upStyle(ratio), `${up}% upvoted`);
  upCell.classList.add("ldgColUp");
  row.append(
    ledgerCell(fmtNum(score), countStyle(score), `${score} points`),
    ledgerCell(comLink, countStyle(coms)),
    upCell,
    ledgerCell(fmtAge(hours), ageStyle(hours))
  );
  for (const cell of row.children) cell.classList.add("ldgNum");

  // Subreddit, next to the numbers so it is read along with them
  const subLink = makeLink(`/r/${sub}+${sub}/`, `r/${sub}`);
  subLink.className = "ldgSub";
  const subCell = ledgerCell(subLink, null);
  subCell.classList.add("ldgSubCell", "ldgColSub");
  row.appendChild(subCell);

  // Thumbnail, linked to the content
  const thumb = makeLink(thumbTarget(info), "");
  thumb.className = "ldgThumb";
  if (info.thumb) {
    const img = document.createElement("img");
    img.src = info.thumb;
    img.alt = "";
    img.loading = "lazy";
    thumb.appendChild(img);
  } else {
    thumb.classList.add("ldgNoThumb");
    thumb.textContent = postTypeLabel(info.type);
  }
  row.appendChild(thumb);

  // Title, after a button for the outside site if there is one, so the
  // article and the comments can each be opened
  const titleCell = document.createElement("div");
  titleCell.className = "ldgCell ldgTitle";
  if (isExternalDomain(domain)) {
    const ext = makeLink(cleanUrl(info.contentHref), domain);
    ext.textContent = domain.replace(/^www\./, "");
    ext.className = "ldgExt";
    ext.title = domain;
    titleCell.appendChild(ext);
  }
  const titleLink = makeLink(comUrl, title);
  titleLink.className = "ldgTitleLink";
  titleLink.title = title;
  titleCell.appendChild(titleLink);
  if (info.flair) {
    const flair = document.createElement("span");
    flair.className = "ldgFlair";
    flair.textContent = info.flair;
    titleCell.appendChild(flair);
  }
  for (const text of info.tags) {
    const tag = document.createElement("span");
    tag.className = "ldgTag";
    tag.textContent = text;
    titleCell.appendChild(tag);
  }
  row.appendChild(titleCell);

  // Author
  const authLink = makeLink(`/user/${author}/`, author);
  authLink.className = "ldgAuth";
  row.appendChild(ledgerCell(authLink, null));
  return row;
}

/**
 * Builds one cell of a ledger row.
 * @param {!Node|string} content What goes in the cell.
 * @param {?Object} style Inline styles (eg colors), if any.
 * @param {string=} title Optional hover text.
 * @return {!HTMLDivElement} The cell.
 */
function ledgerCell(content, style, title) {
  const cell = document.createElement("div");
  cell.className = "ldgCell";
  cell.append(content);
  if (style) applyStyle(style, cell);
  if (title) cell.title = title;
  return cell;
}

/**
 * Builds a plain link.
 * @param {string} href The link target.
 * @param {string} text The link text.
 * @return {!HTMLAnchorElement} The link.
 */
function makeLink(href, text) {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = text;
  return a;
}

/**
 * Link to a post's comments, sorted by top.
 * @param {string} permalink The post's path, eg "/r/sr/comments/id/slug/".
 * @return {string} The URL.
 */
function commentsUrl(permalink) {
  const url = new URL(permalink || "/", window.location.origin);
  url.searchParams.set("sort", "top");
  return url.href;
}

/**
 * Where a post's thumbnail links: the article for outside links, the image
 * itself for image and gif posts, otherwise the comments.
 * @param {!Object} info The post (see postFromShreddit).
 * @return {string} The URL.
 */
function thumbTarget(info) {
  const href = info.contentHref;
  if (href && isExternalDomain(info.domain)) return cleanUrl(href);
  if (href && (info.type === "image" || info.type === "gif")) return href;
  return commentsUrl(info.permalink);
}

/**
 * Whether a post's domain is outside Reddit (Reddit's own are "self.<sr>",
 * i.redd.it, v.redd.it, reddit.com...).
 * @param {?string} domain The post's domain attribute.
 * @return {boolean} True for an outside site.
 */
function isExternalDomain(domain) {
  if (!domain) return false;
  return !/^self\.|(^|\.)(redd\.it|reddit\.com|redditmedia\.com)$/.test(domain);
}

/**
 * Finds a small picture for a post. Compact view has a thumbnail; Card view
 * has only the full media, so a small version of that is used.
 * @param {!Element} post The shreddit-post element.
 * @return {?string} The image URL, or null if there is none.
 */
function postThumbnail(post) {
  const thumbs = post.querySelectorAll(
    '[slot="thumbnail"] img, img[slot="thumbnail"]'
  );
  for (const img of thumbs) {
    const src = img.getAttribute("src");
    if (src && !isIconImage(img)) return src;
  }
  const media = post.querySelector('[slot="post-media-container"]') || post;
  const img = media.querySelector(
    "img.preview-img, img.media-lightbox-img, img.preview-image, img.object-cover"
  );
  const src = img && !isIconImage(img) && smallestSource(img, 200);
  if (src) return src;
  const player = post.querySelector("shreddit-player, shreddit-player-2");
  return player ? player.getAttribute("poster") : null;
}

/**
 * Whether an image is a subreddit icon or emoji rather than post content.
 * @param {!HTMLImageElement} img The image.
 * @return {boolean} True for icons.
 */
function isIconImage(img) {
  const src = img.getAttribute("src") || "";
  return (
    img.classList.contains("shreddit-subreddit-icon__icon") ||
    img.hasAttribute("data-testid") ||
    /emoji\.redditmedia\.com/.test(src)
  );
}

/**
 * Picks the smallest srcset entry at least minWidth wide (else the largest),
 * falling back to the image's src.
 * @param {!HTMLImageElement} img The image.
 * @param {number} minWidth The smallest useful width, in pixels.
 * @return {?string} The image URL, or null if there is none.
 */
function smallestSource(img, minWidth) {
  const srcset = img.getAttribute("srcset") || "";
  let best = null;
  for (const [, url, w] of srcset.matchAll(/(\S+)\s+(\d+)w/g)) {
    const width = Number(w);
    // Grow while still too small; once big enough, shrink toward minWidth
    let better = !best;
    if (best && best.width < minWidth) {
      better = width > best.width;
    } else if (best) {
      better = width >= minWidth && width < best.width;
    }
    if (better) best = { url, width };
  }
  return best ? best.url : img.getAttribute("src");
}

/**
 * Short label for a post with no picture.
 * @param {string} type The post-type attribute value.
 * @return {string} The label.
 */
function postTypeLabel(type) {
  if (!type || type === "multi_media") return "post";
  return type;
}

/**
 * Hours since a post was made.
 * @param {string} stamp The created-timestamp attribute, eg
 *     "2026-12-11T22:37:22.540000+0000".
 * @return {number} The age in hours, or NaN if unreadable.
 */
function postAgeHours(stamp) {
  // Trim to milliseconds and add the colon to the offset, for Date.parse
  const iso = stamp
    .replace(/(\.\d{3})\d*/, "$1")
    .replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
  return (Date.now() - Date.parse(iso)) / 3.6e6;
}

/**
 * Formats an age compactly, eg "45m", "18h", "3d".
 * @param {number} hours The age in hours.
 * @return {string} The age.
 */
function fmtAge(hours) {
  if (isNaN(hours)) return "?";
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + "m";
  if (hours < 48) return Math.round(hours) + "h";
  return Math.round(hours / 24) + "d";
}

/**
 * Formats a count compactly, eg "845", "5.6k", "120k".
 * @param {number} n The count.
 * @return {string} The count.
 */
function fmtNum(n) {
  if (n >= 100000) return Math.round(n / 1000) + "k";
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return String(n);
}

/**
 * Colors for a score or comment count: the scoreToStyle() tiers. Old pages
 * show 10000 and up abbreviated (eg "15.4k"), which gets yellow text, so the
 * same is done here.
 * @param {number} n The count.
 * @return {!Object} Inline styles.
 */
function countStyle(n) {
  return scoreToStyle(n >= 10000 ? fmtNum(n) : String(n)).style;
}

/**
 * Colors for an upvote ratio: purple at 100%, lime at 85%, yellow at 70% or
 * less (the score tier colors).
 * @param {number} ratio The upvote ratio (0-1), or NaN.
 * @return {!Object} Inline styles.
 */
function upStyle(ratio) {
  if (isNaN(ratio)) return {};
  return colorStyle(gradStyle((1 - ratio) / (1 - upMin), upColors));
}

/**
 * Colors for a post's age, on the age gradient.
 * @param {number} hours The age in hours, or NaN.
 * @return {!Object} Inline styles.
 */
function ageStyle(hours) {
  if (isNaN(hours)) return {};
  return colorStyle(gradStyle(hours / ledgerAgeHours));
}

/**
 * A background color with black or white text, whichever reads better.
 * @param {string} hex The background color, "#rrggbb".
 * @return {!Object} Inline styles.
 */
function colorStyle(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lum =
    (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return { backgroundColor: hex, color: lum > 0.58 ? "black" : "white" };
}

/**
 * The upvote ratio at a point on the Up% strip (100% at the left end).
 * @param {number} frac Fraction (0-1) along the strip.
 * @return {number} The ratio.
 */
function fracToRatio(frac) {
  return 1 - frac * (1 - upMin);
}

/** Hides rows that fail a filter, and updates the count and reset button. */
function applyLedgerFilters() {
  const rows = ledger.rows.children;
  for (const row of rows) {
    const old = Number(row.dataset.ageFrac) > ledgerFilters.age;
    const low = Number(row.dataset.ratio) < ledgerFilters.up;
    row.classList.toggle("ldgHidden", old || low);
  }
  // Count what actually shows, so rows hidden by the user style count too
  let shown = 0;
  for (const row of rows) if (row.offsetParent !== null) shown++;
  const note = document.getElementById("ldgNote");
  if (shown === rows.length) {
    note.textContent = `${rows.length} posts`;
  } else {
    note.textContent = `${shown} of ${rows.length} posts`;
  }
  const active =
    ledgerFilters.age !== Infinity || ledgerFilters.up !== -Infinity;
  document.getElementById("ldgReset").style.display = active ? "" : "none";
}

/** Clears every filter. */
function resetLedgerFilters() {
  ledgerFilters.age = Infinity;
  ledgerFilters.up = -Infinity;
  for (const seg of ledger.bar.querySelectorAll(".ldgCut")) {
    seg.classList.remove("ldgCut");
  }
  applyLedgerFilters();
}

/**
 * Sorts the rows by a column.
 * @param {string} key The row dataset key to sort by.
 * @param {boolean} toggle True for a header click: reverse the order if this
 *     column is already sorted, else pick its natural first order. False to
 *     re-apply the current sort (after new rows arrive).
 */
function sortLedger(key, toggle) {
  const isText = ledgerTextKeys.includes(key);
  if (toggle && ledgerSort.key === key) {
    ledgerSort.dir = -ledgerSort.dir;
  } else if (toggle) {
    ledgerSort.key = key;
    // Text A-Z and age newest first; numbers biggest first
    ledgerSort.dir = isText || key === "age" ? 1 : -1;
  }
  const rows = [...ledger.rows.children];
  rows.sort((a, b) => {
    const x = a.dataset[key];
    const y = b.dataset[key];
    if (isText) return ledgerSort.dir * x.localeCompare(y);
    return ledgerSort.dir * ((Number(x) || 0) - (Number(y) || 0));
  });
  ledger.rows.append(...rows);
}

/**
 * Reads the saved row height.
 * @return {number} The height in pixels.
 */
function savedRowHeight() {
  let saved = NaN;
  try {
    saved = Number(localStorage.getItem(rowHeightKey));
  } catch (e) {
    // Storage blocked: use the default
  }
  const { min, max, value } = rowHeightRange;
  if (!saved || saved < min || saved > max) return value;
  return saved;
}

/**
 * Sets the row (and thumbnail) height, and saves it.
 * @param {number} px The height in pixels.
 */
function setRowHeight(px) {
  ledger.root.style.setProperty("--ldgRowH", px + "px");
  document.getElementById("ldgHeight").title = `Row height ${px}px`;
  try {
    localStorage.setItem(rowHeightKey, String(px));
  } catch (e) {
    // Storage blocked: the height just isn't remembered
  }
}

/**
 * Adds the ledger's styles.
 * @param {string} hidden Selector for the parts of Reddit's page to hide.
 *     On a feed: everything but the feed's loader for more posts, which
 *     stays just below our rows.
 */
function setLedgerStyles(hidden) {
  const style = document.createElement("style");
  style.textContent = `
    ${hidden} {
        display: none ! important;
    }

    #ldgRoot {
        --ldgRowH: 62px;
        --ldgThumbW: calc(var(--ldgRowH) * 1.35);
        --ldgCols: ${ledgerColumns.map((col) => col.width).join(" ")};
        position: relative; z-index: 3;
        background: white; color: #1a1a1a;
        font: 14px/1.35 system-ui, sans-serif;
    }
    #ldgRoot a { color: inherit; text-decoration: none; }
    #ldgRoot a:hover { text-decoration: underline; }

    #ldgBar {
        position: sticky; top: 0; z-index: 5;
        display: flex; flex-wrap: wrap; align-items: center; gap: 12px;
        padding: 5px 10px; border-bottom: 1px solid #ddd;
        background: #fafafa; font-size: 12px;
    }
    .ldgName { font-weight: bold; font-size: 14px; }
    .ldgSelect {
        font: inherit; font-size: 12px; padding: 0 2px; height: 20px;
        border: 1px solid #999; border-radius: 3px;
        background: white; color: black; cursor: pointer;
    }
    .ldgLegend, .ldgGroup { display: inline-flex; align-items: center; gap: 4px; }
    .ldgStrip {
        display: inline-flex; height: 14px; border-radius: 3px;
        overflow: hidden; outline: 1px solid rgba(0, 0, 0, 0.15);
    }
    .ldgStrip span { width: 4.5px; cursor: crosshair; }
    .ldgStrip span.ldgCut { outline: 2px solid black; outline-offset: -2px; }
    .ldgEnd { cursor: crosshair; }
    .ldgEnd:hover { text-decoration: underline; }
    #ldgNote { color: #888; font-style: italic; }
    #ldgReset {
        font: inherit; font-size: 11px; padding: 0 8px; cursor: pointer;
        border: 1px solid #999; border-radius: 3px; background: #ffe0e0;
        color: black;
    }
    #ldgReset:hover { background: #ffc8c8; }
    #ldgBar .ldgTor { margin-left: auto; font-size: 12px; }

    /* Right-triangle slider: thin on the left, tall on the right */
    .ldgWedge {
        -moz-appearance: none; appearance: none;
        width: 90px; height: 16px; margin: 0; cursor: ew-resize;
        background: linear-gradient(to top left, #9aa0a8 50%, transparent 50%);
    }
    .ldgWedge::-moz-range-track { background: transparent; }
    .ldgWedge::-moz-range-thumb {
        width: 4px; height: 18px; border: 1px solid #333;
        border-radius: 1px; background: white;
    }

    #ldgHdr, .ldgRow {
        display: grid;
        grid-template-columns: var(--ldgCols);
        align-items: center; font-size: 13px;
    }
    #ldgHdr {
        position: sticky; z-index: 4; height: 24px;
        background: #f0f0f0; border-bottom: 1px solid #ccc; color: #555;
        font-size: 11px; font-weight: bold; text-transform: uppercase;
        letter-spacing: 0.04em;
    }
    #ldgHdr div { padding: 0 6px; cursor: pointer; user-select: none; }
    #ldgHdr div:hover { color: black; }
    #ldgHdr .ldgR { text-align: right; }
    .ldgRow { height: var(--ldgRowH); border-bottom: 1px solid #eee; }
    .ldgRow:hover { background: #f6f8ff; }
    .ldgRow.ldgHidden { display: none ! important; }
    .ldgCell {
        height: 100%; padding: 0 6px; overflow: hidden;
        display: flex; align-items: center;
        white-space: nowrap; text-overflow: ellipsis;
    }
    /* Columns left out (see updateLedgerColumns) */
    #ldgRoot.ldgNoUp .ldgColUp, #ldgRoot.ldgNoSub .ldgColSub {
        display: none ! important;
    }
    .ldgRow > .ldgNum {
        justify-content: flex-end; font-weight: 600;
        font-variant-numeric: tabular-nums;
    }
    .ldgThumb {
        display: flex; align-items: center; justify-content: center;
        width: var(--ldgThumbW); height: calc(var(--ldgRowH) - 6px);
        margin: 0 3px; overflow: hidden; border-radius: 3px;
        background: #f2f2f2;
    }
    /* contain, not cover: the whole picture shows */
    .ldgThumb img {
        width: 100%; height: 100%; max-width: none; margin: 0;
        object-fit: contain; display: block;
    }
    .ldgNoThumb {
        color: #888; font-size: 10px; font-weight: 600;
        text-transform: uppercase; letter-spacing: 0.03em;
    }
    .ldgTitle { gap: 6px; }
    .ldgTitleLink { overflow: hidden; text-overflow: ellipsis; }
    /* Outside site: a small button ahead of the title; long names crop */
    .ldgExt {
        flex: none; max-width: 120px; overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap;
        font-size: 11px; line-height: 16px; padding: 0 6px;
        border: 1px solid #c8ccd2; border-radius: 3px;
        background: #f7f8fa; color: #444;
    }
    #ldgRoot .ldgExt:hover { text-decoration: none; border-color: #888; }
    .ldgTag {
        font-size: 10px; font-weight: bold; padding: 0 4px; line-height: 15px;
        border-radius: 3px; background: #444; color: white;
    }
    /* Right-justified, next to the numbers; long names end in "..." */
    .ldgSubCell { justify-content: flex-end; }
    #ldgRoot .ldgSub {
        color: #2a6; font-size: 9.6px;
        min-width: 0; overflow: hidden; text-overflow: ellipsis;
    }
    #ldgRoot .ldgAuth { color: #888; font-size: 11px; }
    .ldgFlair {
        flex: none; max-width: 140px; overflow: hidden;
        text-overflow: ellipsis; font-size: 10px; line-height: 15px;
        padding: 0 5px; border: 1px solid #ccc; border-radius: 3px;
        color: #666;
    }
    /* Prev and next links, below the rows (Old layout listings) */
    #ldgPages { display: flex; gap: 10px; padding: 10px; }
    #ldgPages:empty { display: none; }
    #ldgRoot .ldgPage {
        padding: 2px 12px; border: 1px solid #999; border-radius: 3px;
        background: #f0f0f0; color: black; font-size: 13px;
    }
    #ldgRoot .ldgPage:hover { background: #e0e6ff; text-decoration: none; }
  `;
  document.head.appendChild(style);
}

function useOld() {
  // auto-redirect to old website if on new one
  const newDom = /^https:\/\/www\./;
  const loc = window.location.href;
  if (newDom.test(loc)) {
    document.location = loc.replace(newDom, "https://old.");
  }
}

function highlightX() {
  // Sometimes spans, sometimes divs. Links for index comment count
  // prettier-ignore
  const elems = document.querySelectorAll(`
    div.score.unvoted,
    div.Comment__metadata,
    span.score.unvoted,
    span.score-hidden,
    a.bylink.comments.may-blank
  `);

  const tally = {};
  logX("Scanning elements for colorization");
  for (const elem of elems) {
    const ptInfo = scoreToStyle(elem.innerText);
    applyStyle(ptInfo.style, elem);
    coms.push({ el: elem.parentNode.parentNode, score: ptInfo.value });
    tally[elem.tagName] = (tally[elem.tagName] || 0) + 1;
  }
  const counts = Object.entries(tally).map(([name, n]) => ` ${name}:${n}`);
  logX("Score styled for:" + counts.join(""));
}

function applyStyle(sty, el) {
  Object.assign(el.style, sty);
}

function scoreToStyle(pts) {
  // Takes a score / vote count and generates style highlighting
  // Also generates placeholder values for non-numerics to aid in sorting
  if (pts === null || pts === undefined) pts = "?";
  pts = pts.replace(/ (point|comment)s?.*/, "");
  if (pts === "[score hidden]") {
    return { style: { backgroundColor: "silver" }, value: 10 };
  }
  if (pts === "[removed]" || pts === "[deleted]") {
    return { style: { backgroundColor: "red" }, value: -10 };
  }
  if (/\dk$/.test(pts)) {
    // abbreviated thousands
    return {
      style: { backgroundColor: "purple", color: "yellow" },
      value: 10000
    };
  }
  const num = parseInt(pts.replace(/,/g, ""), 10);
  // Failed to find a numeric value
  if (isNaN(num)) return { style: {}, value: 0 };
  // Highest tier first; the first one the score reaches is used
  const tiers = [
    [1000, { backgroundColor: "purple", color: "white" }],
    [100, { backgroundColor: "lime", color: "black" }],
    [50, { backgroundColor: "yellow", color: "black" }],
    [-10, {}],
    [-Infinity, { backgroundColor: "black", color: "white" }]
  ];
  const [, style] = tiers.find(([min]) => num >= min);
  return { style, value: num };
}

function filterButtons() {
  if (!comEl) return;
  // sort elements by score
  const clen = coms.length;
  if (clen < 20) return;
  coms.sort((a, b) => b.score - a.score);
  // Style to mask below-threshold comments
  const maskStyle = document.createElement("style");
  const styBits = [];
  for (let si = 2; si <= 10; si++) {
    styBits.push(`.ca${si} * .cm${si}`);
  }
  maskStyle.textContent = styBits.join(",") + " { display: none ! important }";
  comEl.before(maskStyle);
  // Div to hold percentile buttons
  const butDiv = document.createElement("div");
  butDiv.appendChild(noteEl);
  comEl.before(butDiv);
  // Feedback on number of comments being shown:
  noteEl.textContent = "All comments shown";
  noteEl.style.fontStyle = "italic";
  noteEl.style.fontSize = "1em";
  // Make percentile buttons
  let k = 0;
  /* jshint loopfunc: true */
  for (let i = 1; i <= 10; i++) {
    // score threshold for this percentage:
    const thres = coms[Math.ceil((clen * i) / 10) - 1].score;
    // Classes for the comment area that hide every tier below this one
    const hideClasses = [];
    for (let j = i + 1; j <= 10; j++) {
      hideClasses.push("ca" + j);
    }
    const bt = document.createElement("button");
    const label = `${i * 10}%`;
    bt.textContent = label;
    const apply = () => doFilter(hideClasses, label, thres);
    bt.addEventListener("click", apply);
    butDiv.append(bt);
    // Tag each comment with the tier it falls in
    while (k < clen && coms[k].score >= thres) {
      coms[k].el.classList.add("cm" + i);
      k++;
    }
    // Start initially at 10% filtering
    if (i === 1) apply();
  }
}

/**
 * Shows only the comments at or above a percentile tier (Old layout).
 * @param {!Array<string>} hideClasses The "caN" classes to set.
 * @param {string} label The tier, eg "10%".
 * @param {number} threshold The lowest score in the tier.
 */
function doFilter(hideClasses, label, threshold) {
  for (let si = 2; si <= 10; si++) comEl.classList.remove("ca" + si);
  comEl.classList.add(...hideClasses);
  noteEl.textContent = `Top ${label} shown (≥${threshold} points)`;
}

function logX(msg) {
  console.log(msg);
}

/* -------------------------------------------------------------------
 * Colorizing post times
 * This is to allow using filters like "last 24 hours" but highlighting
 * and allowing filtering on entries from the last 8 hours.
 * Use case: Read 24-hour news in morning, read again in evening, filter
 * for last 12 hours
 * -------------------------------------------------------------------
 */

/* Trying to get a gradient that doesn't overlap with score colors
 * and also does not have gray in the middle. I had to add a midpoint
 * color to avoid an ungly center point
 * Colors via https://www.visibone.com/products/ebk1_850.jpg
 *
 * Earlier palettes:
 *   recent = [255, 153, 153]; // Light Red
 *   recent = [255, 0, 204]; // Magenta
 *   middle = [255, 0, 204]; // Magenta
 *   later = [204, 255, 255]; // Light Blue
 */
const recent = [255, 51, 53]; // Light Magenta
const middle = [255, 255, 204]; // Pale Yellow
const later = [51, 153, 255]; // Darker Blue

function midHex(frac, lo, hi) {
  // Given low and high values (0-255) and a fraction between them,
  // return the two character hex value representing that midpoint
  frac = Math.min(Math.max(frac, 0), 1);
  const mid = Math.ceil(lo + frac * (hi - lo));
  return mid.toString(16).padStart(2, "0");
}

/**
 * Color at a point along a three-color gradient, midpoint at 0.5.
 * @param {number} frac Fraction (0-1) along the gradient; clamped.
 * @param {!Array<!Array<number>>=} stops Three [r, g, b] colors; defaults to
 *     the age colors.
 * @return {string} The color as "#rrggbb".
 */
function gradStyle(frac, stops) {
  const [lo, mid, hi] = stops || [recent, middle, later];
  let p1 = lo;
  let p2 = mid;
  if (frac > 0.5) {
    p1 = mid;
    p2 = hi;
    frac = (frac - 0.5) * 2;
  } else {
    frac *= 2;
  }
  return "#" + p1.map((lo, i) => midHex(frac, lo, p2[i])).join("");
}

/* Try to auto-detect the scope of threads being shown
 * That is, look for Reddit's drop-down time filter and parse the current value
 * We will do two things:
 * 1. Determine the current value
 * 2. Add a gradient legend
 * The legend will also be clickable, and will act as a filter
 */

let maxScale = 24;
let maxName = "1 day";
function findScale() {
  // Interface uses "selected" element
  const ok =
    /^(past hour|past 24 hours|past week|past month|past year|all time)$/i;
  const sel = [...document.querySelectorAll(".selected")].find((el) =>
    ok.test(el.innerText)
  );
  if (!sel) return;
  const it = sel.innerText;
  if (/past hour/i.test(it)) {
    maxScale = 1;
    maxName = "1 hour";
  } else if (/week/i.test(it)) {
    maxScale = 24 * 7;
    maxName = "1 week";
  } else if (/month/i.test(it)) {
    maxScale = 30 * 24;
    maxName = "30 days";
  } else if (/year|all/i.test(it)) {
    maxScale = 365 * 24;
    maxName = "1 year";
  }
  // el is going to hold the legend
  const el = document.createElement("span");
  el.textContent = "\u00a0:\u00a0now\u00a0";
  // How many segments in the legend?
  const gradBits = 20;
  // Build color scale with non-breaking spaces
  /* jshint loopfunc: true */
  for (let j = 0; j <= gradBits; j++) {
    const frac = j / gradBits;
    const gb = document.createElement("span");
    gb.textContent = "\u00a0";
    gb.style.backgroundColor = gradStyle(frac);
    // Make each element of legend a clickable interface
    // to the time filter function
    gb.style.cursor = "crosshair";
    gb.addEventListener("click", () => filterByTime(frac));
    el.appendChild(gb);
  }
  // Final text indicating extent of gradient range
  const fin = document.createElement("span");
  fin.textContent = "\u00a0" + maxName;
  // Clicking on the max time should remove all time filters
  fin.style.cursor = "crosshair";
  fin.addEventListener("click", () => filterByTime(Infinity));
  el.appendChild(fin);
  // Append the legend just outside the drop-down interface
  // We will capture the element for use later
  topTarg = sel.parentNode.parentNode;
  topTarg.appendChild(el);
}

/* Find all timestamps and color them with the "recentness" gradient.
 * Also build an array structure of these stamps, which will be used
 * to filter values
 */
const timeFilterList = []; // Will hold {el, frac} for filterable elements
const tre = /^([0-9]+|an?) (minute|hour|day|week|month|year)s?/i;
// Hours in each unit
const unitHours = {
  minute: 1 / 60,
  hour: 1,
  day: 24,
  week: 24 * 7,
  month: 24 * 30,
  year: 24 * 365
};
function colorRecentness() {
  findScale(); // Determine maximum time to scale against
  for (const el of document.querySelectorAll("time")) {
    // Is it in the format 'x hours'? ("a" or "an" mean 1)
    const m = el.innerText.match(tre);
    if (!m) continue;
    const num = /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
    const hours = num * unitHours[m[2].toLowerCase()];
    // Given the current scale, what fraction along the scale
    // is this entry?
    const frac = hours / maxScale;
    el.style.backgroundColor = gradStyle(frac);
    // Can we find a filterable parent?
    const par = parFromTime(el);
    if (par) timeFilterList.push({ el: par, frac });
  }
}

function filterByTime(frac) {
  // onclick event requesting to filter visibile elements to a particular
  // scale fraction or more recent. Older ones are hidden.
  for (const tfl of timeFilterList) {
    tfl.el.style.display = tfl.frac > frac ? "none" : "";
  }
}

function parFromTime(el) {
  // Find the "relevant" parent object from a time element
  // thing = subredit list entry. (Comments are "entry", but matching those
  // caused problems with subreddit lists.)
  return el.parentElement ? el.parentElement.closest(".thing") : null;
}

function torSwap() {
  // Add convienence link to jump between normal and onion sites
  // Do we have a place to put it?
  const tm = topTarg || document.querySelector(".top-matter");
  if (!tm) return;
  tm.appendChild(makeTorButton());
}

/**
 * Builds a button-styled link to this page on the other site: the onion
 * site from the normal one, and back.
 * @return {!HTMLAnchorElement} The button.
 */
function makeTorButton() {
  const but = document.createElement("a");
  // Swap only the domain, keeping the subdomain (www, old, np...)
  const clearDomain = "reddit.com";
  const torDomain =
    "reddittorjg6rue252oqsxryoxengawnmo46qy4kyii5wtqnwfj4ooad.onion";
  const url = new URL(document.location.href);
  const sub = url.hostname.replace(/(^|\.)[^.]+\.[^.]+$/, "$1");
  if (url.hostname.endsWith(torDomain)) {
    // Button will switch to the normal site
    url.hostname = sub + clearDomain;
    but.textContent = "un-Tor";
    but.style.backgroundColor = "tan";
  } else {
    // Button will switch to Onion site
    url.hostname = sub + torDomain;
    but.textContent = "Tor";
    but.style.backgroundColor = "cyan";
  }
  but.href = url.href;
  // Styling anchor as a buttion:
  //  https://stackoverflow.com/a/2906586
  Object.assign(but.style, {
    color: "black",
    textDecoration: "none",
    border: "1px outset buttonborder",
    padding: "1px 6px",
    borderRadius: "3px"
  });
  return but;
}

function basicHyperlinks() {
  // Reddit adds an event that intercepts external events
  // This provides no user value, and can slow down access to the other site
  // StackExchange suggests easiest fix is just to clone the node
  //   https://stackoverflow.com/a/4386514

  const myDomain = window.location.hostname;
  // A static list, so replacing links while looping is safe
  const allLinks = document.querySelectorAll("a");
  logX(`Scanning ${allLinks.length} hyperlinks to remove click intercept`);
  let cleaned = 0;
  for (const lnk of allLinks) {
    // Ignore any links that are to Reddit itself
    if (lnk.hostname === myDomain) {
      // If the link is to a comments page, sort by top unless a sort is set.
      // URL keeps the parameter ahead of any #fragment.
      if (/\/comments\//.test(lnk.pathname)) {
        const url = new URL(lnk.href);
        if (!url.searchParams.has("sort")) {
          url.searchParams.set("sort", "top");
          lnk.href = url.href;
        }
      }
      continue;
    }
    // Replace the link with a copy, which drops Reddit's click handlers
    const cloneLink = lnk.cloneNode(true);
    // Cloning did not seem to sanitize as expected.
    // But removing some Reddit attributes did?
    // The first ATTR is the key one, but clearing the others to tidy up
    cloneLink.removeAttribute("data-outbound-url");
    cloneLink.removeAttribute("data-outbound-expiration");
    cloneLink.removeAttribute("data-href-url");
    lnk.replaceWith(cloneLink);
    cleaned++;
  }
  logX(`  Sanitized ${cleaned} hyperlinks`);
}

function setStyles() {
  const style = document.createElement("style");

  style.textContent = `
    #newGallery {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
    }

    .singleImage {
        max-width: 600px ! important;
        max-height: 600px ! important;
        width: auto;
        height: auto;
        object-fit: contain;
    }
    .tile {
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: #eee;
    }

    .tile img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
        display: block;
        margin-bottom: unset ! important;
    }
    .newCom {
       margin-left: 10px;
       border-left: 1px solid gray;
       border-top: 1px solid gray;
    }
    .metaTab { width: max-content; white-space: nowrap; }
    table { margin-bottom: unset ! important; }
    tbody { line-height: unset ! important; }
    td { padding: 3px ! important; }
    
    .contentNote {
       color: tan;
       font-style: italic;
       padding: 6px;
       border: 1px dashed tan;
       width: max-content;
    }
    /* "N more replies": small, plain text, no icon */
    .moreReplies, .moreReplies button {
       font-size: 0.8em ! important;
       color: gray ! important;
       min-height: unset ! important;
       padding: 0 ! important;
       cursor: pointer;
    }
    .moreReplies button:hover { text-decoration: underline; }
    .moreReplies svg { display: none ! important; }
    .rangeNote {
       color: tan;
       font-style: italic;
       font-size: 0.6em;
    }
    .vidDiv {
        max-width: 600px ! important;
        max-height: 600px ! important;
        width: auto;
        height: auto;
    }
    .vidDiv video {
        max-width: 600px;
        max-height: 600px;
        object-fit: contain;
        display: block;
        width: 100%;
        height: auto;
    }
    .opauthor { background-color: cyan; }
   `;
  document.head.appendChild(style);
  // Tile size will be dynamically controlled with a slider using function below
  const tileSize = document.createElement("style");
  tileSize.id = "tileSize";
  tileSize.textContent = ".tilesz { width: 200px; height: 200px; }";
  document.head.appendChild(tileSize);
}

function resizeTiles(sz) {
  const tileStyles = document.querySelector("#tileSize");
  tileStyles.textContent = `.tilesz { width: ${sz}px; height: ${sz}px; }`;
}
