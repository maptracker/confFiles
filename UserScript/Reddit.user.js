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
// @description   Compact lists of posts, comments and user pages, colored by score and age
// @version       1.12
// @grant         GM_openInTab
// @grant         GM_setClipboard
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
const comAreaClass = "commentarea";
const comEl = document.querySelector("." + comAreaClass);
const noteEl = document.createElement("div");
// Will hold the top-by-date sorter target, if it's found
let topTarg = null;
// Tracking how many times we tried to find content
let contentSearchCount = 0;

logX("-- Reddit Comment Highlighter --");

// Our post page: the whole space, its header, content and comment areas,
// and the holder for Reddit's "load more comments" element
let newSpace, headDiv, contentDiv, commentDiv, moreDiv;
// The shreddit-post element, once found (clearPost() removes it from the page)
let postEl = null;
// Lookup to help rebuild comment hierarchy: thingid => comment record
const comLookup = new Map();
// Original shreddit-comment elements already handled
const doneComs = new WeakSet();

// Post types relocateByType() and probeForContent() know how to show
const knownPostTypes = [
  "text",
  "image",
  "gallery",
  "video",
  "link",
  "customPost"
];

// Rescans the comments shortly after the page changes: a burst of changes
// costs one pass. The changes a pass makes itself trigger one more pass,
// which finds nothing new and changes nothing.
const scheduleScan = batchCalls(scanComments, 200);

// sessionStorage key counting automatic retries from login or humanity walls
const wallRetryKey = "redditCommentsWallRetries";
const wallRetryMax = 10;

// On every page, also those left as they are: a page reached from them must
// load normally for this script to run on it
keepPageLoads();

// Start the handler for this page type, then the general page tweaks
if (identifyContext() !== "wall") setTimeout(modifyDoc, 3000);

function modifyDoc() {
  highlightX();
  filterButtons();
  colorRecentness();
  torSwap();
  basicHyperlinks();
}

/**
 * Makes going to another Reddit page load it as usual, whether by a link, a
 * drop-down menu or an automatic retry. Reddit's own script would fetch the
 * page and put it in the part of the document that we hide: the address would
 * change, but not what is shown.
 */
function keepPageLoads() {
  // Reddit's script listens for "navigate". With "capture", Firefox calls ours
  // first, whichever was added first; Chromium goes by the order added, so
  // there this only works if our script starts first. Reddit still sees changes
  // that stay in the document: #fragments, and addresses set by its own code.
  if (window.navigation) {
    const stopReddit = (e) => {
      // Events of the stand-in below can't be stopped, and needn't be
      if (e.destination.sameDocument || !e.stopImmediatePropagation) return;
      e.stopImmediatePropagation();
    };
    window.navigation.addEventListener("navigate", stopReddit, {
      capture: true
    });
  }
  // For browsers without that event (and at times in Firefox), Reddit has a
  // stand-in that watches for clicks on links, except those marked like this
  const markLink = (e) => {
    const link = e.composedPath().find((el) => el.matches && el.matches("a"));
    if (!link || !link.href) return;
    const [page] = window.location.href.split("#");
    if (link.hash && link.href.split("#")[0] === page) return;
    link.setAttribute("data-navigation-ignore", "1");
  };
  window.addEventListener("click", markLink, { capture: true });
}

/**
 * Works out what kind of page this is and starts the matching handler.
 * @return {?string} "wall" (login or humanity check), "post", "feed" (the
 *     front page, or a New layout subreddit page), "listing" (an Old layout
 *     subreddit page), "user" (a user's Overview, Posts or Comments tab), or
 *     null for pages handled only by modifyDoc().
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

  const isComment = isPostPath(window.location.pathname);
  const isNew = /^www\./.test(window.location.hostname);
  const user = userPageInfo(window.location.pathname);
  if (user && isNew) {
    // Started from a timeout so that every top-level declaration of this
    // script is initialized first.
    setTimeout(() => startUserPage(user, 0), 0);
    return "user";
  }
  if (isComment && isNew) {
    // New Reddit comment page. Started from a timeout so that every
    // top-level declaration of this script is initialized first.
    setTimeout(startPostPage, 0);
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
 * Works out which tab of a user's pages an address is for.
 * @param {string} path The address's path.
 * @return {?{name: string, tab: string}} The user's name, and "overview",
 *     "submitted" or "comments"; null for any other page, including the
 *     user's other tabs and posts on their profile.
 */
function userPageInfo(path) {
  const found = path.match(/^\/user\/([^/]+)(?:\/(submitted|comments))?\/?$/);
  if (!found) return null;
  return { name: found[1], tab: found[2] || "overview" };
}

/**
 * Whether an address is for a post's (comments) page. A user's Comments tab,
 * /user/<name>/comments/, isn't one; a post on their profile,
 * /user/<name>/comments/<id>/, is.
 * @param {string} path The address's path.
 * @return {boolean} True for a post page.
 */
function isPostPath(path) {
  return /\/comments\//.test(path) && !userPageInfo(path);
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

/* -------------------------------------------------------------------
 * Post (comments) pages, New layout
 * Reddit's app is hidden and the post is rebuilt in #newSpace:
 * - A header: one line of colored chips (score, Up%, comments, age,
 *   subreddit, author, flair, outside site), the title, and a details line.
 * - The content. Reddit's own elements are moved in where that keeps them
 *   working (text, players, embeds); images get plain tags. One wedge
 *   slider sets the gallery tile size or the media height.
 * - The comments, filed under their parents as they arrive (with the page,
 *   from "load more comments" and from "N more replies"). A sticky bar
 *   filters them by score and sorts them; replies hang from colored rails.
 * ------------------------------------------------------------------- */

// The post: creation time (ms since 1970), age (hours) and author
const postInfo = { ms: NaN, ageH: NaN, author: null };
// Every relocated comment, in arrival order. Each is a record: el (the
// comment's div), body (its own header and text), kids (its replies' div),
// score, order (arrival), ms (creation time), parent (record or null), masked
// (whether the user style hides it; see applyComFilter()). Also used for a
// user's Comments tab, where parent and kids are always null.
const postComs = [];
// Comment bar settings: the lowest score shown; how a comment below it
// with shown replies looks ("dim" or "hide"); sibling order ("top", "page"
// for Reddit's, "new", "old")
const comView = { thresh: -Infinity, parents: "dim", sort: "top" };
// Rail colors, by comment depth
const railColors = [
  "#8fb3ff",
  "#8bd9a0",
  "#f3c77a",
  "#f29b93",
  "#c9a0f7",
  "#7fd3d3"
];
// Media size sliders, in pixels, remembered between visits
const mediaSizes = {
  tile: {
    key: "redditPostTileSize",
    prop: "--pmTile",
    label: "Tile size",
    min: 100,
    max: 600,
    step: 10,
    value: 200
  },
  height: {
    key: "redditPostMediaHeight",
    prop: "--pmMediaH",
    label: "Media height",
    min: 200,
    max: 1200,
    step: 10,
    value: 600
  }
};
// Hours spanned by the post's age colors
const postAgeScale = 24 * 7;
// The most bars in the comment score chart
const histoBars = 30;

/** Builds our space at the top of the page, then starts filling it. */
function startPostPage() {
  setStyles();
  newSpace = makeEl("div");
  newSpace.id = "newSpace";
  for (const size of Object.values(mediaSizes)) {
    newSpace.style.setProperty(size.prop, savedSize(size) + "px");
  }
  setSilRoot(newSpace);
  headDiv = makeEl("div");
  headDiv.id = "pmHead";
  newSpace.appendChild(headDiv);
  document.body.insertBefore(newSpace, document.body.firstChild);
  logX(`[0] Reddit Comments II - Created ${newSpace.id}`);
  relocateMetadata();
}

/**
 * Builds an element.
 * @param {string} tag The tag name.
 * @param {string=} className Optional class(es).
 * @param {string=} text Optional text content.
 * @return {!HTMLElement} The new element.
 */
function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * Reads a numeric attribute.
 * @param {!Element} el The element.
 * @param {string} name The attribute.
 * @return {number} Its value, or NaN if missing or empty.
 */
function numAttr(el, name) {
  const v = el.getAttribute(name);
  return v === null || v === "" ? NaN : Number(v);
}

/** Waits for the post element, then builds the header from it. */
function relocateMetadata() {
  postEl = document.querySelector("shreddit-post");
  if (!postEl) return retryLater(relocateMetadata, "shreddit-post");
  postInfo.author = postEl.getAttribute("author");
  postInfo.ms = parseStamp(postEl.getAttribute("created-timestamp") || "");
  postInfo.ageH = (Date.now() - postInfo.ms) / 3.6e6;
  logX(`[1] Reddit Comments II - Post found. Author: ${postInfo.author}`);
  const h1 = postEl.querySelector("h1");
  const title = makeEl(
    "h1",
    "pmTitle",
    postEl.getAttribute("post-title") || (h1 ? h1.textContent.trim() : "")
  );
  headDiv.append(buildSummaryLine(), title, buildDetailsLine());
  relocatePostContent();
  return true;
}

/**
 * Builds a small colored box holding a number or short text.
 * @param {string} text The text.
 * @param {?Object} style Inline styles (colors).
 * @param {string=} title Optional hover text.
 * @param {boolean=} small Whether to draw it smaller.
 * @return {!HTMLSpanElement} The chip.
 */
function makeChip(text, style, title, small) {
  const chip = makeEl("span", small ? "pmChip pmSmall" : "pmChip", text);
  if (style) applyStyle(style, chip);
  if (title) chip.title = title;
  return chip;
}

/**
 * Builds a small gray (or dark) label, eg for flair.
 * @param {string} text The label.
 * @param {string=} extra An extra class, eg "pmDark".
 * @return {!HTMLSpanElement} The label.
 */
function makeTag(text, extra) {
  return makeEl("span", extra ? "pmTag " + extra : "pmTag", text);
}

/**
 * Links a user's name to their page. "[deleted]" (or no name) is not a
 * real user: it is shown as plain text.
 * @param {?string} name The user name.
 * @param {string} className Class for the link or text.
 * @param {string=} prefix Text shown before the name, eg "u/".
 * @return {!HTMLElement} The link or text.
 */
function userLink(name, className, prefix) {
  if (!name || name === "[deleted]") {
    return makeEl("span", className + " pmGone", "[deleted]");
  }
  const a = makeLink(userTabUrl(name, "submitted"), (prefix || "") + name);
  a.className = className;
  return a;
}

/**
 * Estimates up and down votes from the score and upvote ratio
 * (up - down = score, up / (up + down) = ratio).
 * @param {number} score The score.
 * @param {number} ratio The upvote ratio (0-1).
 * @return {?{up: number, down: number}} The estimate, or null if the
 *     numbers don't allow one.
 */
function estimateVotes(score, ratio) {
  if (isNaN(score) || isNaN(ratio) || ratio <= 0.5) return null;
  if (ratio >= 1) return { up: score, down: 0 };
  const up = Math.round((score * ratio) / (2 * ratio - 1));
  return { up, down: up - score };
}

/**
 * The header's first line: score, Up%, comments, age, subreddit, author,
 * flair and other tags, the outside site, and the Tor button.
 * @return {!HTMLDivElement} The line.
 */
function buildSummaryLine() {
  const line = makeEl("div", "pmLine1");
  const score = numAttr(postEl, "score");
  const ratio = numAttr(postEl, "upvote-ratio");
  const count = numAttr(postEl, "comment-count");
  const votes = estimateVotes(score, ratio);
  line.appendChild(
    makeChip(isNaN(score) ? "?" : fmtFull(score), countStyle(score), "Score")
  );
  if (!isNaN(ratio)) {
    let tip = "Upvote ratio";
    if (votes) {
      tip =
        `Upvoted ${Math.round(ratio * 100)}%: about ${fmtFull(votes.up)} ` +
        `up, ${fmtFull(votes.down)} down`;
    }
    line.appendChild(
      makeChip(`${Math.round(ratio * 100)}%`, upStyle(ratio), tip)
    );
  }
  if (!isNaN(count)) {
    line.appendChild(
      makeChip(`${fmtNum(count)} com`, countStyle(count), "Comments")
    );
  }
  if (!isNaN(postInfo.ageH)) {
    line.appendChild(
      makeChip(
        fmtAge(postInfo.ageH),
        colorStyle(gradStyle(postInfo.ageH / postAgeScale)),
        fmtDate(postInfo.ms),
        true
      )
    );
  }
  const sub = postEl.getAttribute("subreddit-name");
  if (sub) {
    const a = makeLink(`/r/${sub}/`, "r/" + sub);
    a.className = "pmSub";
    line.appendChild(a);
  }
  line.appendChild(userLink(postInfo.author, "pmAuth", "u/"));
  const flair = postEl.querySelector("shreddit-post-flair");
  const flairText = flair ? flair.textContent.replace(/\s+/g, " ").trim() : "";
  if (flairText) line.appendChild(makeTag(flairText));
  for (const flag of ["spoiler", "nsfw"]) {
    if (postEl.hasAttribute(flag)) line.appendChild(makeTag(flag, "pmDark"));
  }
  const domain = postEl.getAttribute("domain");
  const href = postEl.getAttribute("content-href");
  if (href && isExternalDomain(domain)) {
    const ext = makeLink(cleanUrl(href), domain);
    ext.className = "pmExt";
    ext.title = ext.href;
    line.appendChild(ext);
  }
  line.appendChild(makeEl("span", "pmGrow"));
  line.appendChild(makeTorButton());
  return line;
}

/**
 * The header's last line: the exact date, estimated votes, average points
 * per hour, how often the poster replied, and the post type.
 * @return {!HTMLDivElement} The line.
 */
function buildDetailsLine() {
  const line = makeEl("div", "pmDetails");
  const parts = [];
  if (!isNaN(postInfo.ms)) {
    line.append("Posted ", makeEl("b", "", fmtDate(postInfo.ms)));
  }
  const score = numAttr(postEl, "score");
  const votes = estimateVotes(score, numAttr(postEl, "upvote-ratio"));
  if (votes) {
    parts.push(`≈ ${fmtFull(votes.up)} up / ${fmtFull(votes.down)} down`);
  }
  if (!isNaN(score) && !isNaN(postInfo.ageH)) {
    const perHour = Math.round(score / Math.max(postInfo.ageH, 1));
    parts.push(`${fmtNum(perHour)} pts/h average`);
  }
  for (const text of parts) line.append(" · " + text);
  const op = makeEl("span", "", "");
  op.id = "pmOpCount";
  line.append(op);
  const type = postEl.getAttribute("post-type");
  if (type) line.append(" · " + type);
  return line;
}

/** Updates "OP replied N×" in the details line. */
function updateOpCount() {
  const span = document.getElementById("pmOpCount");
  if (!span || !postInfo.author) return;
  const n = postComs.filter(
    (rec) => rec.body.dataset.author === postInfo.author
  ).length;
  span.textContent = n ? ` · OP replied ${n}×` : "";
}

/**
 * Formats a time as eg "Sun, Nov 30, 2026, 9:32 AM".
 * @param {number} ms The time, in ms since 1970.
 * @return {string} The date, or "?" if unknown.
 */
function fmtDate(ms) {
  if (isNaN(ms)) return "?";
  return new Date(ms).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

/**
 * Formats a number in full, with commas, eg "1,425".
 * @param {number} n The number.
 * @return {string} The number.
 */
function fmtFull(n) {
  return n.toLocaleString("en-US");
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
 * Reads a remembered media size.
 * @param {!Object} size An entry of mediaSizes.
 * @return {number} The size in pixels.
 */
function savedSize(size) {
  let saved = NaN;
  try {
    saved = Number(localStorage.getItem(size.key));
  } catch (e) {
    // Storage blocked: use the default
  }
  if (!saved || saved < size.min || saved > size.max) return size.value;
  return saved;
}

/**
 * Adds the media size slider above the content: tile size for a gallery,
 * otherwise the height of images and videos. The toggle for the SIL icons
 * follows it. Nothing is added for posts without either kind of media (see
 * addSilCommentToggle() for those).
 */
function addMediaBar() {
  const gallery = contentDiv.querySelector("#newGallery");
  const media = contentDiv.querySelector("img.pmMedia, .vidDiv");
  if (!gallery && !media) return;
  const size = gallery ? mediaSizes.tile : mediaSizes.height;
  const range = makeRange(size, (px) => {
    newSpace.style.setProperty(size.prop, px + "px");
    range.title = `${size.label} ${px}px`;
    try {
      localStorage.setItem(size.key, String(px));
    } catch (e) {
      // Storage blocked: the size just isn't remembered
    }
  });
  range.className = "pmWedge";
  range.value = savedSize(size);
  range.title = `${size.label} ${range.value}px`;
  const bar = makeEl("div", "pmMediaBar");
  bar.append(size.label, range, buildSilToggle());
  if (gallery) {
    const n = gallery.children.length;
    bar.append(`${n} images · click one for full size`);
    bar.append(buildGalleryOpenAll(gallery));
  }
  contentDiv.before(bar);
}

/**
 * Builds "Open all: [Content]" for a gallery: a background tab for each
 * image, in gallery order, as the ledger's "Open all" does for rows.
 * @param {!HTMLDivElement} gallery The #newGallery div.
 * @return {!HTMLSpanElement} The button and its (?) note.
 */
function buildGalleryOpenAll(gallery) {
  const urls = [...gallery.querySelectorAll("a[href]")].map((a) => a.href);
  const but = makeOpenAllButton("content", "Content", () => {
    // Each new tab goes right after this one: open the last one first
    for (const url of [...urls].reverse()) openBackgroundTab(url);
    logX(`[+] Reddit Comments - Opened ${urls.length} gallery tabs`);
  });
  but.title = `Open ${urls.length} tabs, one for each image`;
  const group = makeEl("span", "ldgGroup");
  group.append("Open all:", but, buildTabHelp("gallery"));
  return group;
}

// Simple Image Library (SIL) text. The functions using these are pure (no
// page access), so scratch tests can run them in node.
const silHeader = [
  "# Directives for Simple Image Library (SIL), a Linux command-line image management tool",
  "#   https://github.com/VCF/simpleImageLibrary"
];
const silNoneNote =
  "# No images are currently selected, pick at least one image to queue for loading in SIL";
// A run of emoji with the spaces around it. Each emoji is a keycap, a flag
// letter or tag, a skin tone, a pictograph (but not the copyright,
// registered and trademark signs) or a variation selector, plus any joiners
// and selectors after it. Built from a string because jshint (esversion 6)
// may reject \p{} in a literal.
const silEmojiRun = new RegExp(
  "\\s*(?:(?:[0-9#*]\\uFE0F?\\u20E3|\\p{Regional_Indicator}" +
    "|[\\u{E0020}-\\u{E007F}\\u{1F3FB}-\\u{1F3FF}\\uFE0E\\uFE0F]" +
    "|(?![\\u00A9\\u00AE\\u2122])\\p{Extended_Pictographic})" +
    "[\\u200D\\uFE0E\\uFE0F]*\\s*)+",
  "gu"
);

/**
 * Cleans a title for SIL: line breaks become spaces and emoji are removed,
 * without leaving a double space where one was.
 * @param {?string} text The caption or post title.
 * @return {string} The cleaned title; "" if nothing is left.
 */
function silCleanTitle(text) {
  return (text || "")
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(silEmojiRun, (run) => (/\s/.test(run) ? " " : ""))
    .trim();
}

/**
 * Quotes a title for SIL: in double quotes, or in single quotes if it holds
 * double ones. If it holds both kinds, its double quotes are removed.
 * @param {string} title The cleaned title.
 * @return {string} The quoted title.
 */
function silQuote(title) {
  if (!title.includes('"')) return `"${title}"`;
  if (!title.includes("'")) return `'${title}'`;
  return `"${title.replace(/"/g, "")}"`;
}

/**
 * Chooses the title of one of the post's own media: its caption, else the
 * post title, numbered if other selected media would get the same one.
 * @param {!Object} rec The media record; see silText().
 * @param {string} postTitle The post's title.
 * @param {boolean} numbered Whether to number an uncaptioned title.
 * @return {string} The title, not yet quoted.
 */
function silTitle(rec, postTitle, numbered) {
  const caption = silCleanTitle(rec.caption);
  if (caption) return caption;
  const title = silCleanTitle(postTitle);
  const number = String(rec.number).padStart(2, "0");
  // A post title that was only emoji leaves just the number
  if (!title) return number;
  return numbered ? `${number} ${title}` : title;
}

/**
 * Builds the clipboard text for SIL from the selected media: the posts' own
 * media (titled, in a tagged block for each subreddit), then media from
 * comments (bare URLs, untagged).
 * @param {!Array<{kind: string, number: number, caption: string,
 *     url: string, selected: boolean, subreddit: (string|undefined),
 *     title: (string|undefined)}>} records All media on the page.
 *     `kind` is "post" or "comment"; `number` is the position in the post
 *     (from 1; unused for comments); `caption` is "" when absent. Post media
 *     are sorted by number, comment media stay in the order given. In a list
 *     of posts, each record is the only one of its post, and has that post's
 *     `subreddit` and `title`; these replace the next two arguments.
 * @param {string} subreddit The subreddit's name, without "r/"; "" if the
 *     page isn't from one subreddit.
 * @param {string} postTitle The post's title; "" if the page isn't a post.
 * @return {string} The text, ending in a line break.
 */
function silText(records, subreddit, postTitle) {
  const picked = records.filter((rec) => rec.selected);
  const header = silHeader.join("\n");
  const tagLine = (sub) => `TAG=Reddit/${sub}`;
  const pageTag = subreddit ? `\n${tagLine(subreddit)}` : "";
  if (picked.length === 0) return `${header}${pageTag}\n${silNoneNote}\n`;
  const post = picked
    .filter((rec) => rec.kind === "post")
    .sort((a, b) => a.number - b.number);
  const comment = picked.filter((rec) => rec.kind === "comment");
  // Media with a title of their own are alone in their post: no number
  const numbered =
    post.filter((rec) => !rec.title && !silCleanTitle(rec.caption)).length > 1;
  // One list for each subreddit, in the order they first appear
  const bySub = new Map();
  for (const rec of post) {
    const sub = rec.subreddit || subreddit;
    let title = silTitle(rec, postTitle, numbered);
    if (rec.title) title = silTitle(rec, rec.title, false);
    if (!bySub.has(sub)) bySub.set(sub, []);
    bySub.get(sub).push(`${silQuote(title)}\n${rec.url}`);
  }
  // Blocks are separated by a blank line, but the first tag directly follows
  // the header, and so does the closing tag if nothing is between them. A tag
  // replaces the one before it, so only the last needs closing.
  const blocks = [];
  for (const [sub, items] of bySub) blocks.push(tagLine(sub), ...items);
  if (post.length > 0) {
    blocks[0] = `${header}\n${blocks[0]}`;
    blocks.push("TAG=");
  } else {
    blocks.push(header + (pageTag && `${pageTag}\nTAG=`));
  }
  blocks.push(...comment.map((rec) => rec.url));
  return blocks.join("\n\n") + "\n";
}

// SIL shortcuts on the page: a toggle shows or hides an icon on each image,
// and clicking an icon adds that image to, or takes it out of, the text on
// the clipboard.
const silStateKey = "redditSilShortcuts";
// Every image or video with an icon: the records silText() takes, plus
// `icon`, the icon's button, and for videos `findUrl` (see addSilIcon()).
const silRecords = [];
// The element holding all the icons, and the toast: newSpace on a post page and
// a user's Comments tab, the ledger on a user's Posts tab. Its class silOn
// shows the icons.
let silRoot = null;
// Milliseconds a toast stays up
const silToastTime = 2500;
let silToastTimer = 0;
// Icon shapes, as [SVG tag, attributes], on a 24 x 24 grid. "logo" is
// SIL's own; "check" marks a selected image.
const silShapes = {
  logo: [
    ["rect", { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }],
    ["rect", { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }],
    ["rect", { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }],
    ["path", { d: "M14 17.5h7M17.5 14v7" }]
  ],
  check: [
    ["circle", { cx: 12, cy: 12, r: 11 }],
    ["path", { d: "M6.5 12.5l4 4 7-8" }]
  ]
};

/**
 * Reads whether the SIL icons were last left on.
 * @return {boolean} True if on; false if off, never set or unreadable.
 */
function savedSilState() {
  try {
    return localStorage.getItem(silStateKey) === "on";
  } catch (e) {
    // Storage blocked: start with the icons off
    return false;
  }
}

/**
 * Sets the element that will hold the SIL icons, showing or hiding them as
 * last left. Needed before any other SIL part is built.
 * @param {!HTMLElement} root The element; see silRoot.
 */
function setSilRoot(root) {
  silRoot = root;
  root.classList.add("silRoot");
  root.classList.toggle("silOn", savedSilState());
}

/**
 * Draws one of the SIL icon shapes.
 * @param {string} name A key of silShapes.
 * @return {!SVGElement} The drawing.
 */
function silSvg(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", name === "logo" ? "silLogo" : "silCheck");
  for (const [tag, attrs] of silShapes[name]) {
    const part = document.createElementNS(ns, tag);
    for (const key of Object.keys(attrs)) part.setAttribute(key, attrs[key]);
    svg.appendChild(part);
  }
  return svg;
}

/**
 * Builds the button that shows or hides the SIL icons. Hiding them keeps
 * the selection and leaves the clipboard alone.
 * @return {!HTMLButtonElement} The toggle.
 */
function buildSilToggle() {
  const but = makeEl("button", "silIcon silToggle");
  but.type = "button";
  but.title = "Toggle Simple Image Library shortcuts";
  but.setAttribute("aria-pressed", silRoot.classList.contains("silOn"));
  but.appendChild(silSvg("logo"));
  but.addEventListener("click", () => {
    const isOn = silRoot.classList.toggle("silOn");
    but.setAttribute("aria-pressed", isOn);
    try {
      localStorage.setItem(silStateKey, isOn ? "on" : "off");
    } catch (e) {
      // Storage blocked: the state just isn't remembered
    }
  });
  return but;
}

/**
 * Records an image or video and puts its SIL icon in the upper right corner
 * of a box around it.
 * @param {!HTMLElement} box The box. It must not be (in) a link, or a click
 *     on the icon would follow it.
 * @param {{kind: string, number: number, caption: string, url: string}}
 *     info The media; see silText(). When `url` is "", `findUrl` must be a
 *     function returning a promise of it, called when the icon is clicked.
 * @return {!Object} The new record, already in silRecords.
 */
function addSilIcon(box, info) {
  const icon = makeEl("button", "silIcon silPick");
  icon.type = "button";
  const rec = Object.assign({ selected: false, icon }, info);
  icon.addEventListener("click", () => pickSilMedia(rec));
  silRecords.push(rec);
  box.classList.add("silBox");
  box.appendChild(icon);
  drawSilIcon(rec, 0);
  return rec;
}

/**
 * Gives a video a SIL icon. Its URL is looked up only when clicked: for a
 * streamed video that means reading its playlists.
 * @param {!HTMLElement} box The box around the video; see addSilIcon().
 * @param {string} kind "post" or "comment".
 * @param {!Element} player Reddit's player for the video.
 * @param {string=} src The video file, for a player that doesn't name one.
 */
function addSilVideo(box, kind, player, src = "") {
  const findUrl = () => silVideoFile(player, src);
  addSilIcon(box, { kind, number: 1, caption: "", url: "", findUrl });
}

/**
 * Looks up the best file of a video.
 * @param {?Element} player Reddit's player for the video, if found.
 * @param {string=} src The video file, for a player that doesn't name one.
 * @return {!Promise<string>} The file's URL. Rejects if there is none.
 */
function silVideoFile(player, src = "") {
  const url = (player && playerVideoUrl(player)) || src;
  if (isHlsUrl(url)) return hlsTallestFile(url);
  if (/^https?:/.test(url)) return Promise.resolve(url);
  return Promise.reject(new Error("the player names no video file"));
}

/**
 * Gives a ledger row a SIL icon, ahead of everything else in its title cell,
 * if the post is a single image or video. Galleries get none, nor do Imgur
 * links to a page instead of a file.
 * @param {!Object} info The post (see postFromShreddit).
 * @param {!HTMLElement} titleCell The row's title cell.
 */
function addSilRowIcon(info, titleCell) {
  const { media, post, sub, title } = info;
  if (!media || media.images + media.videos !== 1) return;
  const rec = { kind: "post", number: 1, caption: "", url: "" };
  Object.assign(rec, { subreddit: sub, title });
  if (/^(jpe?g|png|gif|webp|mp4|webm)$/.test(urlExtension(media.url))) {
    rec.url = media.url;
  } else if (urlHost(media.url) === "v.redd.it") {
    // Reddit's player stays in the hidden feed
    rec.findUrl = () => silVideoFile(post.querySelector(playerSelector));
  } else {
    return;
  }
  const box = makeEl("span", "ldgSil");
  titleCell.prepend(box);
  addSilIcon(box, rec);
}

/**
 * Finds the best image file behind the link around a comment's image or GIF.
 * Reddit's own copies (preview.redd.it) are named after the original, which
 * is on i.redd.it. Images from elsewhere (external-preview.redd.it) are
 * signed, so their link is used as it is.
 * @param {?Element} link The link, if any.
 * @return {string} The image's URL, or "" if the link isn't to an image.
 */
function silCommentFile(link) {
  if (!link || !/\.(jpe?g|png|gif|webp)$/i.test(link.pathname)) return "";
  // Eg /some-post-title-v0-lmwliztpf17i1.png, or just /lmwliztpf17i1.png
  const own = link.pathname.match(/^\/(?:.*-v\d+-)?([a-z0-9]+\.[a-z]+)$/i);
  if (link.hostname === "preview.redd.it" && own) {
    return `https://i.redd.it/${own[1]}`;
  }
  return link.href;
}

/**
 * Gives each image in a comment a SIL icon. Only images Reddit shows as a
 * figure count, which leaves out inline emotes and avatars.
 * @param {!Element} text The comment's text div.
 */
function addSilCommentImages(text) {
  for (const img of text.querySelectorAll("figure.rte-media a > img")) {
    // srcset only has smaller copies
    const link = img.parentNode;
    const url = silCommentFile(link) || largestSourceSet(img);
    if (!url || /[?&]blur=/.test(url)) continue;
    const box = makeEl("div", "silFit");
    link.replaceWith(box);
    box.appendChild(link);
    addSilIcon(box, { kind: "comment", number: 0, caption: "", url });
  }
}

/**
 * Puts the SIL toggle in the comment bar once a comment has media, on posts
 * without a media bar to hold it and on a user's Comments tab.
 */
function addSilCommentToggle() {
  if (newSpace.querySelector(".silToggle")) return;
  if (!silRecords.some((rec) => rec.kind === "comment")) return;
  document.getElementById("pmComNote").before(buildSilToggle());
}

/**
 * Lists the records in Reddit's order, for silText(). On a post page that is
 * the page's: comments loaded later can belong above earlier ones, and
 * sorting comments only sets the CSS `order`. Sorting the ledger does move
 * its rows, but their records were added in Reddit's order.
 * @return {!Array<!Object>} The records.
 */
function silPageOrder() {
  if (silRoot === ledger.root) return [...silRecords];
  /* jshint bitwise: false */
  const after = Node.DOCUMENT_POSITION_FOLLOWING;
  return [...silRecords].sort((a, b) =>
    a.icon.compareDocumentPosition(b.icon) & after ? -1 : 1
  );
}

/**
 * Counts images in words.
 * @param {number} n The number.
 * @return {string} Eg "1 image" or "3 images".
 */
function silCount(n) {
  return n === 1 ? "1 image" : `${n} images`;
}

/**
 * Makes an icon match its record.
 * @param {!Object} rec The record.
 * @param {number} count How many images are selected on the page.
 */
function drawSilIcon(rec, count) {
  rec.icon.replaceChildren(silSvg(rec.selected ? "check" : "logo"));
  rec.icon.setAttribute("aria-pressed", rec.selected);
  if (rec.selected) {
    rec.icon.title =
      "This image has been added to your SIL configuration - " +
      `${silCount(count)} currently in clipboard`;
  } else {
    rec.icon.title =
      "Click to add Simple Image Library (SIL) download instructions " +
      "to the clipboard";
  }
}

/**
 * Handles a click on an icon. A video's URL is looked up first, once; if
 * that fails the video isn't selected, and the clipboard is left alone.
 * @param {!Object} rec The record.
 * @return {!Promise<void>} Resolves once done.
 */
function pickSilMedia(rec) {
  if (rec.url) return toggleSilMedia(rec);
  // Ignore more clicks during the lookup
  if (rec.icon.hasAttribute("aria-busy")) return Promise.resolve();
  rec.icon.setAttribute("aria-busy", "true");
  return rec
    .findUrl()
    .catch((e) => {
      logX(`[x] Reddit Comments - No video file for SIL: ${e.message}`);
      return "";
    })
    .then((url) => {
      rec.icon.removeAttribute("aria-busy");
      if (url) {
        rec.url = url;
        return toggleSilMedia(rec);
      }
      showSilToast(rec.icon, "Could not find the video file, nothing copied");
      return undefined;
    });
}

/**
 * Selects an image, or takes it out if it was selected, then copies the
 * rebuilt text and says so. If the copy fails the selection is put back, so
 * the icons keep matching the clipboard.
 * @param {!Object} rec The image's record.
 * @return {!Promise<void>} Resolves once done.
 */
function toggleSilMedia(rec) {
  rec.selected = !rec.selected;
  // Media in a list of posts have their own title
  const title = headDiv ? headDiv.querySelector(".pmTitle").textContent : "";
  return copyText(silText(silPageOrder(), silSubreddit(), title))
    .then(() => (rec.selected ? "copied" : "removed"))
    .catch((e) => {
      logX(`[x] Reddit Comments - Clipboard copy failed: ${e}`);
      rec.selected = !rec.selected;
      return "";
    })
    .then((done) => {
      // Every selected icon's hover text holds the count
      const count = silRecords.filter((other) => other.selected).length;
      for (const other of silRecords) drawSilIcon(other, count);
      let message = "Could not copy to the clipboard";
      if (done) message = `SIL instruction ${done}, ${silCount(count)}`;
      showSilToast(rec.icon, message);
      // In the ledger, a selected row mustn't stay hidden behind a copy of it
      const isBuried = (other) =>
        other.selected && other.icon.closest(".ldgCopy");
      if (silRecords.some(isBuried)) applyLedgerFilters();
    });
}

/**
 * Finds the subreddit for the SIL tag: the name after /r/ in the page's
 * address, else the post's own (eg on /comments/<id>).
 * @return {string} The name, without "r/"; "" on a user's page, where each
 *     record has its own.
 */
function silSubreddit() {
  const named = location.pathname.match(/^\/r\/([^/]+)/);
  if (named) return named[1];
  return (postEl && postEl.getAttribute("subreddit-name")) || "";
}

/**
 * Puts text on the clipboard. Without GM_setClipboard (eg in a test page)
 * falls back to the browser's own, which needs a recent click.
 * @param {string} text The text.
 * @return {!Promise<void>} Rejects if the copy failed.
 */
function copyText(text) {
  if (typeof GM_setClipboard === "function") {
    // In a promise, so that an error it throws is a rejection too
    return new Promise((resolve) => {
      GM_setClipboard(text, "text/plain");
      resolve();
    });
  }
  // Absent on pages not served securely
  if (!navigator.clipboard) return Promise.reject(new Error("no clipboard"));
  return navigator.clipboard.writeText(text);
}

/**
 * Shows a short message above an icon, or below it when there is no room,
 * replacing any earlier one. It goes in silRoot because tiles and rows cut
 * off whatever sticks out of them.
 * @param {!HTMLElement} icon The icon.
 * @param {string} message The message.
 */
function showSilToast(icon, message) {
  // Hidden (icons turned off, comment folded) while a video was looked up
  if (!icon.offsetParent) return;
  let toast = document.getElementById("silToast");
  if (!toast) {
    toast = makeEl("div");
    toast.id = "silToast";
    toast.setAttribute("role", "status");
    silRoot.appendChild(toast);
  }
  toast.textContent = message;
  const gap = 4;
  const at = icon.getBoundingClientRect();
  const space = silRoot.getBoundingClientRect();
  const width = toast.offsetWidth;
  const height = toast.offsetHeight;
  // Centered on the icon, but within the window
  const maxLeft = document.documentElement.clientWidth - width - gap;
  // A user page's banner covers the top of the window
  const banner = document.getElementById("usrBanner");
  const minTop = banner ? banner.offsetHeight : 0;
  const middle = at.left + at.width / 2 - width / 2;
  const left = Math.max(gap, Math.min(middle, maxLeft));
  let top = at.top - height - gap;
  if (top < minTop) top = at.bottom + gap;
  toast.style.left = `${left - space.left}px`;
  toast.style.top = `${top - space.top}px`;
  clearTimeout(silToastTimer);
  silToastTimer = setTimeout(() => toast.remove(), silToastTime);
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
 * Adds the post's video to contentDiv, in a size-limiting wrapper with a SIL
 * icon.
 * @param {!Element} child The video element, or Reddit's player itself.
 * @param {!Element} player Reddit's player for the video.
 * @param {string=} src The video file, for a player that doesn't name one.
 */
function addVideo(child, player, src) {
  // Reddit's player fills its wrapper until fitPlayer() knows its size
  const pDiv = makeEl("div", child === player ? "vidDiv" : "vidDiv silFit");
  pDiv.appendChild(child);
  contentDiv.appendChild(pDiv);
  addSilVideo(pDiv, "post", player, src);
}

/** Hides Reddit's own app, which keeps trying to show the original page. */
function hideApp() {
  const app = document.querySelector("shreddit-app");
  if (app) app.style.display = "none";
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
      // banner) itself. A post with neither once the page has loaded is
      // just a title (common on eg AskReddit).
      if (
        post.querySelector(
          'shreddit-post-text-body, [slot="post-removed-banner"]'
        )
      ) {
        return true;
      }
      if (document.readyState === "complete") {
        logX("[3] Reddit Comments II - Title-only text post");
        return true;
      }
      return false;
    case "video": {
      const player = post.querySelector("shreddit-player");
      return (
        !!player && (relocatePackagedVideo(player) || relocateHlsVideo(player))
      );
    }
    case "link":
      return relocateLink(post);
    default:
      // "image", "gallery" and "customPost" are handled well by
      // probeForContent()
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
  const oneimg = primaryImage(post);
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

  // An interactive app ("customPost"): show its snapshot image
  const surface = post.querySelector("devvit2-surface");
  if (surface && relocateAppSnapshot(surface)) return true;

  const media = post.querySelector('[slot="post-media-container"]');
  if (media) return relocateAsIs(media);

  // Text-only posts: finalizeContentRelocation() moves the text
  if (post.querySelector("shreddit-post-text-body")) return true;
  return false;
}

/**
 * Finds the post's main image. On spoiler posts #post-image is a blurred
 * copy, so the unblurred one Reddit marks as primary media is preferred.
 * @param {!Element} post The shreddit-post element.
 * @return {?HTMLImageElement} The image, or null.
 */
function primaryImage(post) {
  const choices = [
    post.querySelector("img[data-post-media-primary]"),
    document.getElementById("post-image")
  ].filter(Boolean);
  const clear = choices.find((img) => {
    const src = largestSourceSet(img);
    return src && !/[?&]blur=/.test(src);
  });
  return clear || choices[0] || null;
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
  const img = primaryImage(post);
  if (img && relocateSingleImage(img)) return true;
  const href = post.getAttribute("content-href");
  if (!href) return false;
  appendLink(cleanUrl(href));
  return true;
}

/**
 * Shows the snapshot image of an interactive app post (Devvit), from the
 * `init` JSON of its surface element. The app itself only runs inside
 * Reddit's page.
 * @param {!Element} surface The devvit2-surface element.
 * @return {boolean} True if a snapshot was shown.
 */
function relocateAppSnapshot(surface) {
  let init;
  try {
    init = JSON.parse(surface.getAttribute("init") || "{}");
  } catch (e) {
    logX("[x] Reddit Comments II - Unreadable app post data");
    return false;
  }
  const src = init.postStyles && init.postStyles.shareImageUrl;
  if (!src) return false;
  logX("[3] Reddit Comments II - Content type: App post snapshot");
  const a = makeLink(src, "");
  const img = makeEl("img", "pmMedia");
  img.src = src;
  img.alt = "Snapshot of the app";
  a.appendChild(img);
  const name = init.appName ? ` ("${init.appName}")` : "";
  const note = makeEl(
    "div",
    "contentNote",
    `Interactive app post${name}: showing its snapshot image. ` +
      "The app itself only runs in Reddit's own page."
  );
  contentDiv.append(a, note);
  return true;
}

function finalizeContentRelocation() {
  relocatePostText();
  clearPost();
  addMediaBar();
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
  // The gallery container (addMediaBar() adds the tile size slider)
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
    tile.appendChild(imgA);
    imgA.appendChild(image);
    tiles.push(tile);
    // The page shows a preview copy: SIL gets the original and the caption,
    // both elsewhere in the same slide
    const slide = el.closest("li");
    const original =
      slide && slide.querySelector('img[src^="https://i.redd.it/"]');
    const caption =
      slide && slide.querySelector("gallery-caption[image-caption]");
    addSilIcon(tile, {
      kind: "post",
      number: tiles.length,
      caption: caption ? caption.getAttribute("image-caption") : "",
      url: original ? original.src : src
    });
  }
  if (tiles.length === 0) {
    logX("[.] Reddit Comments II - Awaiting gallery images");
    return false;
  }
  div.append(...tiles);
  contentDiv.append(div);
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
    addVideo(player, player);
    fitPlayer(player);
  } else {
    logX("[3] Reddit Comments II - Content type: Video");
    // Relocating the original video didn't work at all
    // We'll make a new, clean video tag and just move the source over
    addVideo(makeVideoTag(src, null), player, src);
  }
  return true;
}

/**
 * Builds a plain video element. Its size comes from the styles (the media
 * height slider).
 * @param {?string} src The video file URL; null for none (eg a source set
 *     later by playHlsPlain()).
 * @param {?string} poster Optional preview image URL.
 * @return {!HTMLVideoElement} The new video element.
 */
function makeVideoTag(src, poster) {
  const newVid = document.createElement("video");
  newVid.controls = true;
  newVid.muted = true;
  newVid.preload = "auto";
  if (poster) newVid.poster = poster;
  if (!src) return newVid;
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
  const poster = player.getAttribute("poster");
  addVideo(makeVideoTag(best.source.url, poster), player);
  return true;
}

/**
 * Picks a player's video file: the tallest MP4 in `packaged-media-json`,
 * else its `src` attribute, else its first source child.
 * @param {!Element} player The shreddit-player element.
 * @return {?string} The video URL, or null.
 */
function playerVideoUrl(player) {
  const json = player.getAttribute("packaged-media-json");
  if (json) {
    try {
      const perms = JSON.parse(json).playbackMp4s.permutations;
      if (perms && perms.length) {
        return perms.reduce((a, b) =>
          b.source.dimensions.height > a.source.dimensions.height ? b : a
        ).source.url;
      }
    } catch (e) {
      logX("[x] Reddit Comments - Unreadable packaged-media-json");
    }
  }
  const src = player.querySelector("source[src]");
  return player.getAttribute("src") || (src && src.getAttribute("src"));
}

/** Largest download, in bytes, chosen for an HLS video (fits MSE limits). */
const hlsMaxBytes = 80e6;

/**
 * Reads the attributes of an HLS tag line (`#EXT-X-...:A=1,B="x,y"`).
 * @param {string} line The tag line.
 * @return {!Object<string, string>} Attribute values, quotes removed.
 */
function m3uAttrs(line) {
  const attrs = {};
  const body = line.slice(line.indexOf(":") + 1);
  for (const [, key, val] of body.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    attrs[key] = val.replace(/^"|"$/g, "");
  }
  return attrs;
}

/**
 * Fetches an HLS playlist as text.
 * @param {string} url The playlist URL.
 * @return {!Promise<string>} The playlist text.
 */
function fetchPlaylist(url) {
  return fetch(url).then((resp) => {
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
    return resp.text();
  });
}

/**
 * Reads an HLS media playlist whose segments are byte ranges of one MP4
 * file (Reddit's CMAF layout).
 * @param {string} url The media playlist URL.
 * @return {!Promise<?{file: string, duration: number}>} The MP4 URL and
 *     length in seconds, or null if the segments are separate files.
 */
function hlsMediaFile(url) {
  return fetchPlaylist(url).then((text) => {
    const map = text.match(/^#EXT-X-MAP:.*$/m);
    const uri = map && m3uAttrs(map[0]).URI;
    if (!uri) return null;
    let duration = 0;
    for (const [, secs] of text.matchAll(/^#EXTINF:([\d.]+)/gm)) {
      duration += Number(secs);
    }
    return { file: new URL(uri, url).href, duration };
  });
}

/**
 * Reads the variant streams of an HLS master playlist.
 * @param {string} text The master playlist.
 * @param {string} master Its URL (relative URIs are resolved against it,
 *     and its query is kept).
 * @return {!Array<!Object>} One record per stream: uri, height (the short
 *     side), bandwidth, vCodec, aCodec and audio (playlist URL or null),
 *     tallest first; for equal heights, the richer sound first.
 */
function hlsStreams(text, master) {
  const lines = text.split(/\r?\n/);
  const query = new URL(master).search;
  const near = (uri) => {
    const u = new URL(uri, master);
    u.search = query;
    return u.href;
  };
  const audios = {};
  const streams = [];
  lines.forEach((line, i) => {
    if (line.startsWith("#EXT-X-MEDIA:")) {
      const a = m3uAttrs(line);
      if (a.TYPE === "AUDIO" && a.URI) audios[a["GROUP-ID"]] = near(a.URI);
    } else if (line.startsWith("#EXT-X-STREAM-INF:") && lines[i + 1]) {
      const a = m3uAttrs(line);
      const res = (a.RESOLUTION || "0x0").split("x").map(Number);
      const codecs = (a.CODECS || "").split(",");
      streams.push({
        uri: near(lines[i + 1].trim()),
        height: Math.min(res[0], res[1]),
        bandwidth: Number(a.BANDWIDTH) || 0,
        vCodec: codecs.find((c) => !/^mp4a/.test(c)) || "avc1.4d401f",
        aCodec: codecs.find((c) => /^mp4a/.test(c)) || "mp4a.40.2",
        audio: a.AUDIO ? audios[a.AUDIO] : null
      });
    }
  });
  streams.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  return streams;
}

/**
 * Finds the MP4 files behind a Reddit HLS master playlist. Reddit keeps
 * video and sound in separate files, and its player joins them with Media
 * Source Extensions (which is why the player's own video has a `blob:`
 * source that can't be reused). Picks the tallest rendition expected to
 * fit in hlsMaxBytes.
 * @param {string} master The master playlist URL (the player's `src`).
 * @return {!Promise<?Object>} {video, videoType, audio, audioType} (audio
 *     fields null for silent videos), or null if the layout isn't known.
 */
function hlsVideoFiles(master) {
  let streams;
  let pick;
  let video;
  return fetchPlaylist(master)
    .then((text) => {
      streams = hlsStreams(text, master);
      return streams.length ? hlsMediaFile(streams[0].uri) : null;
    })
    .then((first) => {
      if (!first) return null;
      pick =
        streams.find((s) => (s.bandwidth * first.duration) / 8 < hlsMaxBytes) ||
        streams[streams.length - 1];
      return pick === streams[0] ? first : hlsMediaFile(pick.uri);
    })
    .then((found) => {
      video = found;
      return video && pick.audio ? hlsMediaFile(pick.audio) : null;
    })
    .then((audio) => {
      if (!video) return null;
      return {
        video: video.file,
        videoType: `video/mp4; codecs="${pick.vCodec}"`,
        audio: audio ? audio.file : null,
        audioType: audio ? `audio/mp4; codecs="${pick.aCodec}"` : null
      };
    });
}

/**
 * Finds the tallest MP4 behind a Reddit HLS master playlist, whatever its
 * size (hlsVideoFiles() may settle for a smaller one). It has no sound:
 * Reddit keeps that in a separate file.
 * @param {string} master The master playlist URL.
 * @return {!Promise<string>} The MP4's URL. Rejects if there is none.
 */
function hlsTallestFile(master) {
  const url = corsVideoUrl(master);
  return fetchPlaylist(url)
    .then((text) => {
      const streams = hlsStreams(text, url);
      return streams.length ? hlsMediaFile(streams[0].uri) : null;
    })
    .then((found) => {
      if (!found) throw new Error("Unknown HLS layout");
      return found.file;
    });
}

/**
 * Appends one chunk to a SourceBuffer.
 * @param {!SourceBuffer} buf The buffer (not updating).
 * @param {!Uint8Array} chunk The bytes.
 * @return {!Promise<void>} Resolves when the buffer has taken them.
 */
function appendChunk(buf, chunk) {
  return new Promise((resolve, reject) => {
    buf.addEventListener("updateend", resolve, { once: true });
    buf.addEventListener("error", reject, { once: true });
    buf.appendBuffer(chunk);
  });
}

/**
 * Downloads a file into a SourceBuffer, a chunk at a time, so playback can
 * start before the download ends.
 * @param {!SourceBuffer} buf The buffer.
 * @param {string} url The file URL.
 * @return {!Promise<void>} Resolves when all of the file is appended.
 */
function streamIntoBuffer(buf, url) {
  return fetch(url).then((resp) => {
    if (!resp.ok || !resp.body) {
      throw new Error(`HTTP ${resp.status} for ${url}`);
    }
    const reader = resp.body.getReader();
    const next = () =>
      reader.read().then(({ done, value }) => {
        if (done) return undefined;
        return appendChunk(buf, value).then(next);
      });
    return next();
  });
}

/**
 * Plays a Reddit HLS video in a plain video element: the video and sound
 * MP4 files are fed to one MediaSource, so the browser's own controls
 * (volume included) work as usual.
 * @param {!HTMLVideoElement} vid The video element.
 * @param {string} master The HLS master playlist URL.
 * @return {!Promise<void>} Rejects if the video can't be played this way.
 */
function playHlsPlain(vid, master) {
  if (!window.MediaSource) {
    return Promise.reject(new Error("No MediaSource support"));
  }
  return hlsVideoFiles(corsVideoUrl(master)).then((files) => {
    if (!files) throw new Error("Unknown HLS layout");
    const tracks = [[files.video, files.videoType]];
    if (files.audio) tracks.push([files.audio, files.audioType]);
    const bad = tracks.find(([, type]) => !MediaSource.isTypeSupported(type));
    if (bad) throw new Error(`Unsupported type ${bad[1]}`);
    const ms = new MediaSource();
    const opened = new Promise((resolve) =>
      ms.addEventListener("sourceopen", resolve, { once: true })
    );
    vid.src = URL.createObjectURL(ms);
    return opened
      .then(() => {
        URL.revokeObjectURL(vid.src);
        return Promise.all(
          tracks.map(([url, type]) =>
            streamIntoBuffer(ms.addSourceBuffer(type), url)
          )
        );
      })
      .then(() => {
        if (ms.readyState === "open") ms.endOfStream();
      });
  });
}

/**
 * cf.v.redd.it sends no Access-Control-Allow-Origin header, so fetch()
 * fails there; v.redd.it serves the same (signed) paths with "*". Relative
 * playlist entries then resolve to v.redd.it as well.
 * @param {string} url A video URL.
 * @return {string} The URL on v.redd.it, if it was on cf.v.redd.it.
 */
function corsVideoUrl(url) {
  return url.replace(/^https:\/\/cf\.v\.redd\.it\//, "https://v.redd.it/");
}

/**
 * Starts playHlsPlain() once the video is near the screen, so videos far
 * down a comment thread aren't downloaded unless reached.
 * @param {!HTMLVideoElement} vid The video element (already in the page).
 * @param {string} master The HLS master playlist URL.
 * @param {function(!Error)} onFail Called if the video can't be played.
 */
function loadHlsWhenNear(vid, master, onFail) {
  const obs = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      obs.disconnect();
      playHlsPlain(vid, master).catch((err) => {
        logX(`[x] Reddit Comments - HLS video failed: ${err.message}`);
        onFail(err);
      });
    },
    { rootMargin: "800px" }
  );
  obs.observe(vid);
}

/**
 * Makes a callback that puts an element back where its stand-in is.
 * @param {!Element} standIn The element now in the page.
 * @param {!Element} original The element to restore.
 * @return {function()} The callback.
 */
function swapBack(standIn, original) {
  return () => {
    // A bare player has no width of its own for a box to shrink to
    if (/^shreddit-player/i.test(original.tagName)) {
      standIn.parentNode.classList.remove("silFit");
    }
    standIn.replaceWith(original);
  };
}

/**
 * Whether a URL is an HLS playlist.
 * @param {?string} url The URL.
 * @return {boolean} True for .m3u8 URLs.
 */
function isHlsUrl(url) {
  return !!url && /\.m3u8(\?|$)/.test(url);
}

/**
 * Shows the post's Reddit-hosted HLS video as a plain video tag (see
 * playHlsPlain()). If that fails, Reddit's own player is shown instead.
 * @param {!Element} player The shreddit-player element.
 * @return {boolean} True if the player has an HLS source.
 */
function relocateHlsVideo(player) {
  const master = player.getAttribute("src");
  if (!isHlsUrl(master)) return false;
  logX("[3] Reddit Comments II - Content type: HLS video");
  const vid = makeVideoTag(null, player.getAttribute("poster"));
  addVideo(vid, player);
  loadHlsWhenNear(vid, master, () => {
    // Swap only the video: the wrapper also holds its SIL icon
    vid.parentNode.classList.remove("silFit");
    vid.replaceWith(player);
    fitPlayer(player);
  });
  return true;
}

/**
 * Sizes Reddit's own player to its video, so its controls span only the
 * video and not the whole page width. The video lives in the player's
 * shadow root, which page styles can't reach.
 * @param {!Element} player The shreddit-player element.
 */
function fitPlayer(player) {
  const fit = () => {
    const vid = player.shadowRoot && player.shadowRoot.querySelector("video");
    if (!vid || !vid.videoWidth) return false;
    const h = `min(var(--pmMediaH), ${vid.videoHeight}px)`;
    player.style.setProperty("display", "block", "important");
    player.style.setProperty("height", h, "important");
    player.style.setProperty("width", "auto", "important");
    player.style.setProperty("max-width", "100%", "important");
    player.style.aspectRatio = `${vid.videoWidth} / ${vid.videoHeight}`;
    vid.style.setProperty("width", "100%", "important");
    vid.style.setProperty("object-fit", "contain", "important");
    // The wrapper can now shrink to the video, with the SIL icon on it
    player.parentNode.classList.add("silFit");
    return true;
  };
  if (fit()) return;
  // Wait (up to 30 seconds) for the player to learn its video's size
  let tries = 0;
  const timer = setInterval(() => {
    if (fit() || ++tries > 30) clearInterval(timer);
  }, 1000);
}

/**
 * Replaces each Reddit player in a comment's text with a plain video tag,
 * dropping everything Reddit wraps around it (figure, link, sizing divs,
 * loaders), and gives it a SIL icon. A figure's caption, if any, is kept
 * below the video. Players marked `gif` loop and play on their own, muted;
 * others start unmuted.
 * @param {!Element} text The comment's text div.
 */
function plainCommentVideos(text) {
  for (const player of text.querySelectorAll(
    "shreddit-player, shreddit-player-2"
  )) {
    const url = playerVideoUrl(player);
    if (!url) {
      logX("[x] Reddit Comments - Comment video without a source");
      continue;
    }
    // An HLS playlist isn't a video file: playHlsPlain() reads it
    const hls = isHlsUrl(url);
    const vid = makeVideoTag(hls ? null : url, player.getAttribute("poster"));
    vid.className = "cmtVid";
    vid.preload = "metadata";
    if (player.hasAttribute("gif")) {
      vid.loop = true;
      vid.autoplay = true;
    } else {
      // Plays only when clicked, so sound can be on. Comment videos are
      // small, and Firefox drops the volume button from narrow videos, so
      // a muted one could not be unmuted.
      vid.muted = false;
    }
    // The outermost wrapper still inside the comment text
    let outer = player.closest("figure") || player.closest("a") || player;
    if (!text.contains(outer) || outer === text) outer = player;
    const cap = outer.querySelector("figcaption");
    const box = makeEl("div", "silFit");
    outer.replaceWith(box);
    box.appendChild(vid);
    // A GIF is played as an MP4 made from it: SIL gets the GIF itself
    const file = silCommentFile(player.closest("a"));
    if (player.hasAttribute("gif") && /\.gif(\?|$)/i.test(file)) {
      addSilIcon(box, { kind: "comment", number: 0, caption: "", url: file });
    } else {
      addSilVideo(box, "comment", player);
    }
    if (cap) box.after(makeEl("div", "cmtVidCap", cap.textContent.trim()));
    // If that fails, Reddit's own player goes back, inside the box
    if (hls) loadHlsWhenNear(vid, url, swapBack(vid, outer));
  }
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

  const box = makeEl("div", "silFit");
  box.appendChild(imgA);
  contentDiv.appendChild(box);
  const newImg = document.createElement("img");
  newImg.src = src;
  newImg.className = "pmMedia";
  imgA.appendChild(newImg);
  // SIL gets the original, not the preview copy shown, and never the
  // blurred copy of a spoiler post
  const href = postEl.getAttribute("content-href") || "";
  const url = href.startsWith("https://i.redd.it/") ? href : src;
  if (!/[?&]blur=/.test(url)) {
    addSilIcon(box, { kind: "post", number: 1, caption: "", url });
  }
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

/** Builds the comment bar and areas, then files the comments in the page. */
function relocateComments() {
  newSpace.appendChild(buildCommentBar());
  commentDiv = makeEl("div", "cmtList");
  commentDiv.id = "commentDiv";
  // Holds Reddit's "load more comments" element below our comments
  moreDiv = document.createElement("div");
  moreDiv.id = "moreDiv";
  newSpace.append(commentDiv, moreDiv);
  // Rescan whenever anything is added to the page: comments arrive with the
  // page, from the "load more comments" element, and from "more replies"
  new MutationObserver(scheduleScan).observe(document.body, {
    childList: true,
    subtree: true
  });
  scanComments();
}

/**
 * Builds a row of buttons of which one is chosen, eg sort orders.
 * @param {!Array<!Array<string>>} choices [value, label] pairs.
 * @param {string} current The value chosen at first.
 * @param {function(string)} onPick Called with the value picked.
 * @return {!HTMLSpanElement} The buttons.
 */
function makeSeg(choices, current, onPick) {
  const box = makeEl("span", "pmSeg");
  /* jshint loopfunc: true */
  for (const [value, label] of choices) {
    const b = makeEl("button", value === current ? "pmOn" : "", label);
    b.type = "button";
    b.addEventListener("click", () => {
      for (const x of box.children) x.classList.remove("pmOn");
      b.classList.add("pmOn");
      onPick(value);
    });
    box.appendChild(b);
  }
  return box;
}

/**
 * Builds a labelled group for the comment bar.
 * @param {string} label The label.
 * @param {...!Node} kids What follows the label.
 * @return {!HTMLSpanElement} The group.
 */
function barGroup(label, ...kids) {
  const g = makeEl("span", "pmGroup", label + " ");
  g.append(...kids);
  return g;
}

/**
 * Builds the score chart filter for a comment bar. updateHistogram() draws
 * the bars.
 * @return {!HTMLSpanElement} The chart, with its label and "all".
 */
function buildScoreChart() {
  const histo = makeEl("span");
  histo.id = "pmHisto";
  histo.title = "Click a bar: show comments scoring at least that much";
  histo.addEventListener("click", histoClick);
  const all = makeEl("span", "pmAll", "all");
  all.title = "Show every comment";
  all.addEventListener("click", () => setComThreshold(-Infinity));
  return barGroup("Score", histo, all);
}

/**
 * Builds the place for the number of comments shown, which applyComFilter()
 * fills in.
 * @return {!HTMLSpanElement} The empty note.
 */
function buildCommentNote() {
  const note = makeEl("span", "pmNote");
  note.id = "pmComNote";
  return note;
}

/**
 * The sticky bar above the comments: score chart filter, how parents of
 * shown comments look, sort order, collapse all, the count shown, and the
 * post title (to keep it in view while reading).
 * @return {!HTMLDivElement} The bar.
 */
function buildCommentBar() {
  const bar = makeEl("div");
  bar.id = "pmComBar";
  const parents = makeSeg(
    [
      ["dim", "dim"],
      ["hide", "hide"]
    ],
    comView.parents,
    (v) => {
      comView.parents = v;
      applyComFilter();
    }
  );
  parents.title =
    "How a comment below the cutoff looks when it has replies above it";
  const sort = makeSeg(
    [
      ["top", "top"],
      ["page", "Reddit"],
      ["new", "new"],
      ["old", "old"]
    ],
    comView.sort,
    (v) => {
      comView.sort = v;
      sortComments();
    }
  );
  const collapse = makeEl("button", "pmBtn", "collapse all");
  collapse.type = "button";
  collapse.addEventListener("click", () => {
    const close = collapse.textContent === "collapse all";
    for (const rec of postComs) {
      if (!rec.parent) setCollapsed(rec, close);
    }
    collapse.textContent = close ? "expand all" : "collapse all";
  });
  const pin = makeEl("span", "pmPin", postEl.getAttribute("post-title") || "");
  bar.append(
    makeEl("b", "", "Comments"),
    buildScoreChart(),
    barGroup("Parents", parents),
    barGroup("Sort", sort),
    collapse,
    buildCommentNote(),
    pin
  );
  return bar;
}

/**
 * Shows only comments scoring at least this much (and their parents).
 * @param {number} thresh The lowest score shown; -Infinity for all.
 */
function setComThreshold(thresh) {
  comView.thresh = thresh;
  applyComFilter();
}

/**
 * Hides comments below the score cutoff. A hidden comment whose replies
 * are shown stays as context: dimmed, or (with "hide") just its rail.
 * Comments the user style hides whole (only on a user's page, where they have
 * a subreddit) count in the total, but not as shown.
 */
function applyComFilter() {
  // With our own hiding undone, what is still hidden is masked
  for (const rec of postComs) rec.el.classList.remove("cmtOut");
  for (const rec of postComs) {
    rec.masked = getComputedStyle(rec.el).display === "none";
  }
  const keep = new Set(postComs.filter((rec) => rec.score >= comView.thresh));
  const context = new Set();
  for (const rec of keep) {
    for (let p = rec.parent; p && !keep.has(p); p = p.parent) context.add(p);
  }
  const dim = comView.parents === "dim";
  for (const rec of postComs) {
    const shown = keep.has(rec);
    const ctx = context.has(rec);
    rec.el.classList.toggle("cmtOut", !shown && !ctx);
    rec.el.classList.toggle("cmtDim", ctx && dim);
    rec.el.classList.toggle("cmtBare", ctx && !dim);
  }
  const note = document.getElementById("pmComNote");
  if (note) {
    const cut = comView.thresh > -Infinity;
    const count = [...keep].filter((rec) => !rec.masked).length;
    note.textContent =
      `${count} of ${postComs.length} comments` +
      (cut ? ` (≥ ${fmtFull(comView.thresh)} pts)` : "");
  }
  updateHistogram();
}

/**
 * Redraws the score chart: one bar per comment ranked by score, or
 * histoBars bars of equal shares when there are more. Bar height follows
 * the score (log scale), color the score tier.
 */
function updateHistogram() {
  const histo = document.getElementById("pmHisto");
  if (!histo) return;
  const ranked = postComs
    .filter((rec) => !rec.masked)
    .map((rec) => rec.score)
    .sort((a, b) => b - a);
  const n = ranked.length;
  const nb = Math.min(n, histoBars);
  const logMax = Math.log10(Math.max(2, ranked[0] || 2)) + 0.3;
  const bars = [];
  /* jshint loopfunc: true */
  for (let b = 0; b < nb; b++) {
    const rank = Math.floor(((b + 1) * n) / nb);
    const score = ranked[rank - 1];
    const bar = makeEl("span");
    const ht = 2 + (20 * Math.log10(Math.max(1, score) + 1)) / logMax;
    bar.style.height = ht + "px";
    bar.style.backgroundColor = countStyle(score).backgroundColor || "#ccc";
    bar.title = `Top ${rank}: ≥ ${fmtFull(score)} points`;
    if (score < comView.thresh) bar.classList.add("pmOut");
    bar.dataset.score = score;
    bars.push(bar);
  }
  histo.replaceChildren(...bars);
}

/**
 * Sets the score cutoff from a click anywhere on the score chart, not
 * just on a bar: the gaps between bars, the space above short bars and
 * the chart's padding all count. A click goes to the first bar whose
 * right edge is past it, so a gap counts as the bar to its right
 * (the lower score); past the last bar counts as the last bar. A click on
 * a bar itself uses that bar.
 * @param {!MouseEvent} ev The click on #pmHisto.
 */
function histoClick(ev) {
  const histo = ev.currentTarget;
  const bars = histo.children;
  if (!bars.length) return;
  if (ev.target.parentNode === histo) {
    setComThreshold(Number(ev.target.dataset.score));
    return;
  }
  let hit = bars[bars.length - 1];
  for (const bar of bars) {
    // Bars are drawn snapped to whole pixels, and clicks come in whole
    // pixels: the pixel column at a bar's rounded right edge is the gap
    if (ev.clientX < Math.round(bar.getBoundingClientRect().right)) {
      hit = bar;
      break;
    }
  }
  setComThreshold(Number(hit.dataset.score));
}

/**
 * Orders each comment's replies (and the top-level comments) by the
 * chosen sort. Uses the CSS `order` property, so nothing moves in the
 * page: moving Reddit's reply loaders could disturb them.
 */
function sortComments() {
  const keys = {
    top: (a, b) => b.score - a.score || a.order - b.order,
    page: (a, b) => a.order - b.order,
    new: (a, b) => b.ms - a.ms,
    old: (a, b) => a.ms - b.ms
  };
  const byList = new Map();
  for (const rec of postComs) {
    const list = rec.parent ? rec.parent.kids : commentDiv;
    if (!byList.has(list)) byList.set(list, []);
    byList.get(list).push(rec);
  }
  for (const recs of byList.values()) {
    recs.sort(keys[comView.sort]);
    recs.forEach((rec, i) => {
      rec.el.style.order = String(i);
    });
  }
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
    sortComments();
    applyComFilter();
    updateOpCount();
    addSilCommentToggle();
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

/**
 * Rebuilds one comment in our layout and files it under its parent:
 *   div.cmt (--rail: its depth's color)
 *     div.cmtBody[data-author]: header row and text
 *     div.cmtKids: its replies, then its "N more replies" loader
 * data-author is on the body only, so the user style's author rules hide
 * the comment but not the replies to it.
 * @param {!Element} com The shreddit-comment element.
 * @return {boolean} True if it was relocated.
 */
function moveOneComment(com) {
  if (!com || doneComs.has(com)) return false;

  const comID = com.getAttribute("thingid");
  if (comID && comLookup.has(comID)) {
    // A relocated DIV was already made for this ID
    // This shouldn't happen, but I think some comments may be
    // re-loading into the DOM? Hide it, but don't count it as moved.
    markDone(com);
    return false;
  }
  const author = com.getAttribute("author") || "";
  const score = numAttr(com, "score");
  const rec = {
    el: makeEl("div", "cmt"),
    body: makeEl("div", "cmtBody"),
    kids: makeEl("div", "cmtKids"),
    score: isNaN(score) ? 0 : score,
    order: postComs.length,
    ms: parseStamp(com.getAttribute("created") || ""),
    parent: null
  };
  // Without an ID (never seen so far) it can't be a reply's parent
  if (comID) comLookup.set(comID, rec);
  const depth = Number(com.getAttribute("depth")) || 0;
  rec.el.style.setProperty("--rail", railColors[depth % railColors.length]);
  // Lets the div[data-author] rules in Reddit.user.css match this comment
  setDataAttr(rec.body, "author", author);
  rec.body.appendChild(buildCommentHead(rec, author, score));

  // Only the comment's own text: a deleted comment has none, and a plain
  // descendant search would take its first reply's text instead
  const comVal = ownCommentPart(com, '[slot="comment"]')[0];
  // Reddit's intermediate div is skipped. Deleted and removed comments come
  // without text
  const inner = comVal && comVal.firstElementChild;
  rec.body.appendChild(buildCommentText(inner, "[deleted]"));

  // Replies not loaded yet ("N more replies"), below the loaded ones
  const moreReplies = findMoreReplies(com);
  if (moreReplies) {
    const box = makeEl("div", "moreReplies");
    box.title = "Load more replies";
    box.appendChild(moreReplies);
    rec.kids.appendChild(box);
  }
  // Clicking the rail itself (not a reply) folds the comment
  rec.kids.addEventListener("click", (e) => {
    if (e.target === rec.kids) setCollapsed(rec, true);
  });
  rec.el.append(rec.body, rec.kids);

  // Where should we attach this comment? Does it have a parent?
  let list = commentDiv;
  const parID = com.getAttribute("parentid");
  if (parID) {
    // A parent is mentioned. It should already have been dealt with
    if (comLookup.has(parID)) {
      rec.parent = comLookup.get(parID);
      list = rec.parent.kids;
    } else {
      logX(
        `[x] Reddit Comments - Comment ${comID} could not find parent ${parID}`
      );
    }
  }
  list.appendChild(rec.el);
  postComs.push(rec);
  markDone(com);
  return true;
}

/**
 * Builds a comment's text: Reddit's own elements, moved, with plain videos,
 * SIL icons and clean links.
 * @param {?Element|undefined} source The element holding the text, if any.
 * @param {string} missing What to show without one.
 * @return {!HTMLDivElement} The text.
 */
function buildCommentText(source, missing) {
  const text = makeEl("div", "cmtText");
  if (source) text.append(...source.childNodes);
  else text.appendChild(makeEl("i", "pmGone", missing));
  plainCommentVideos(text);
  addSilCommentImages(text);
  sanitizeLinks(text);
  return text;
}

/**
 * Builds the triangle that folds and unfolds a comment.
 * @param {!Object} rec The comment's record.
 * @return {!HTMLSpanElement} The toggle.
 */
function buildFoldToggle(rec) {
  const tog = makeEl("span", "cmtTog", "▾");
  tog.title = "Fold";
  tog.addEventListener("click", () =>
    setCollapsed(rec, !rec.el.classList.contains("cmtClosed"))
  );
  return tog;
}

/**
 * Builds a comment's score chip.
 * @param {number} score The score, or NaN if hidden.
 * @return {!HTMLSpanElement} The chip.
 */
function buildScoreChip(score) {
  const text = isNaN(score) ? "?" : fmtFull(score);
  return makeChip(text, countStyle(score), "Score");
}

/**
 * Builds a comment's header row: fold toggle, score, author (OP marked),
 * and how long after the post it came.
 * @param {!Object} rec The comment's record.
 * @param {string} author The author's name.
 * @param {number} score The score, or NaN if hidden.
 * @return {!HTMLDivElement} The row.
 */
function buildCommentHead(rec, author, score) {
  const head = makeEl("div", "cmtHead");
  head.append(
    buildFoldToggle(rec),
    buildScoreChip(score),
    userLink(author, "cmtAuth")
  );
  if (author && author === postInfo.author && author !== "[deleted]") {
    head.appendChild(makeTag("OP", "pmOp"));
  }
  if (!isNaN(rec.ms)) {
    // Colored by when in the post's life it came: red early, blue late
    const afterH = (rec.ms - postInfo.ms) / 3.6e6;
    const ageH = (Date.now() - rec.ms) / 3.6e6;
    head.appendChild(
      makeChip(
        "+" + fmtAge(afterH),
        colorStyle(gradStyle(afterH / Math.max(postInfo.ageH, 1))),
        `${fmtDate(rec.ms)} (${fmtAge(ageH)} ago), ` +
          `${fmtAge(afterH)} after the post`,
        true
      )
    );
  }
  head.appendChild(makeEl("span", "cmtHidden"));
  return head;
}

/**
 * Folds or unfolds a comment: its text and replies hide, and its header
 * says how many replies are hidden.
 * @param {!Object} rec The comment's record.
 * @param {boolean} closed Whether to fold it.
 */
function setCollapsed(rec, closed) {
  rec.el.classList.toggle("cmtClosed", closed);
  rec.body.querySelector(".cmtTog").textContent = closed ? "▸" : "▾";
  // On a user's page there are no replies
  if (!rec.kids) return;
  const n = rec.kids.querySelectorAll(".cmt").length;
  rec.body.querySelector(".cmtHidden").textContent =
    closed && n ? `(${n} ${n === 1 ? "reply" : "replies"} hidden)` : "";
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
  const loaders = ownCommentPart(
    com,
    'faceplate-partial.more-comments-partial[loading="action"]'
  );
  return loaders[0] || null;
}

/**
 * Finds the elements inside a comment that belong to it, not to one of its
 * replies. Replies are nested inside their parent's shreddit-comment, so a
 * plain querySelector also finds the replies' parts: wrong whenever the
 * comment lacks the part itself (eg a deleted comment has no text).
 * @param {!Element} com The shreddit-comment element.
 * @param {string} selector What to look for.
 * @return {!Array<!Element>} The comment's own matches, in page order.
 */
function ownCommentPart(com, selector) {
  return Array.from(com.querySelectorAll(selector)).filter(
    (el) => el.parentElement.closest("shreddit-comment") === com
  );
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
 * User pages, New layout: a banner about the user, with links to their
 * Posts and Comments tabs, pinned above the ledger (Posts) or the list of
 * comments. That list looks like a post page's, but is flat, and says which
 * post each comment is on. The Overview, which only merges the two tabs,
 * moves on to Posts, unless the profile is hidden or empty.
 * ------------------------------------------------------------------- */

// The tabs linked from the banner: the last part of the address, and label
const userTabs = [
  ["submitted", "Posts"],
  ["comments", "Comments"]
];
// Sort orders of a user's posts and comments. Reddit starts with New
const userSorts = ["hot", "new", "top"];
// Karma is colored as a score this many times smaller
const postKarmaScale = 100;
const commentKarmaScale = 1000;
// How many times, a second apart, to look for a part of the page
const userTriesMax = 10;
// Everything around a New layout feed: Reddit's header and side columns, and
// whatever is beside the feed on its way up (banner, title, tabs). :has()
// only looks at descendants, so the feed itself must be excluded by name: on
// the front page it is a child of main, and hiding it stops Reddit's loader
// from ever seeing the viewport
const feedSurroundings = `
    reddit-header-large, #left-sidebar-container, #right-sidebar-container,
    #subgrid-container > :not(shreddit-feed, :has(shreddit-feed)),
    main#main-content > :not(shreddit-feed, :has(shreddit-feed)),
    main#main-content :has(shreddit-feed)
      > :not(shreddit-feed, :has(shreddit-feed))`;

/**
 * The address of one of a user's tabs.
 * @param {string} name The user's name.
 * @param {string} tab "submitted" or "comments".
 * @return {string} The path.
 */
function userTabUrl(name, tab) {
  return `/user/${name}/${tab}/`;
}

/**
 * Waits for a user page's feed, then adds the banner and the ledger (Posts)
 * or list of comments, or moves on from the Overview to Posts. A page without
 * a feed (eg an error message) is left as it is.
 * @param {{name: string, tab: string}} user See userPageInfo().
 * @param {number} tries How many times this was tried already.
 */
function startUserPage(user, tries) {
  const feed = document.querySelector("shreddit-feed");
  const isOverview = user.tab === "overview";
  const hasItems =
    !!feed && !!feed.querySelector("shreddit-post, shreddit-profile-comment");
  if (isOverview && hasItems) {
    // Replaces this page in the history, so Back doesn't return to it
    window.location.replace(userTabUrl(user.name, "submitted"));
    return;
  }
  const isEmpty = !!feed && !!feed.querySelector("#empty-feed-content");
  if (!hasItems && !isEmpty && tries < userTriesMax) {
    logX("[.] Reddit Comments - Awaiting the user's feed");
    setTimeout(() => startUserPage(user, tries + 1), 1000);
    return;
  }
  if (!feed) {
    logX("[x] Reddit Comments - User page without a feed");
    return;
  }
  logX(`[1] Reddit Comments - User page: ${user.name}, ${user.tab}`);
  setUserStyles();
  document.body.prepend(buildUserBanner(user));
  if (isOverview) return;
  const isPosts = user.tab === "submitted";
  const sorting = userSorting(user);
  // Nothing in one of Top's time ranges: keep the bar, to pick another
  if (hasItems || sorting.showRange) {
    if (isPosts) startUserLedger(userLedgerPage(user.name, sorting));
    else startUserComments(sorting);
  } else if (!isEmpty) {
    // Neither items nor Reddit's message about that
    addUserNote(isPosts ? "No posts" : "No comments");
  }
}

/**
 * Adds a line of text below the banner, on a page without a list.
 * @param {string} text The text.
 */
function addUserNote(text) {
  document.getElementById("usrBanner").after(makeEl("div", "usrNote", text));
}

/**
 * Works out how a user's Posts or Comments tab is sorted. The sort and time
 * range are both in the address's parameters: ?sort=top&t=year.
 * @param {{name: string, tab: string}} user See userPageInfo().
 * @return {{sorts: !Array<!Object>, showRange: boolean, range: string}} The
 *     sort orders and time range, as in ledgerPage.
 */
function userSorting({ name, tab }) {
  const param = new URLSearchParams(window.location.search).get("sort") || "";
  let sort = "new";
  if (userSorts.includes(param.toLowerCase())) sort = param.toLowerCase();
  const isTop = sort === "top";
  const base = userTabUrl(name, tab);
  return {
    sorts: userSorts.map((s) => ({
      label: s[0].toUpperCase() + s.slice(1),
      // Few users have a top post of the past day, Top's usual range
      href: `${base}?sort=${s}${s === "top" ? "&t=all" : ""}`,
      selected: s === sort
    })),
    showRange: isTop,
    range: isTop ? pageRange() || "all" : ""
  };
}

/**
 * The hours spanned by the age colors on a user's page: a year, as these
 * pages go back years, unless a time range is picked.
 * @param {string} range The time range, or "".
 * @return {number} The hours.
 */
function userAgeHours(range) {
  return topRangeHours[range] || topRangeHours.year;
}

/**
 * Describes a user's Posts tab for the ledger.
 * @param {string} name The user's name.
 * @param {!Object} sorting See userSorting().
 * @return {!Object} The page details (see ledgerPage).
 */
function userLedgerPage(name, sorting) {
  const page = {
    name: `u/${name}`,
    openMax: openBatchSize,
    markFrom: startCount(),
    isUser: true
  };
  return Object.assign(page, sorting);
}

/**
 * Builds the ledger of a user's posts, below the banner.
 * @param {!Object} page See userLedgerPage().
 */
function startUserLedger(page) {
  // Reddit's message about an empty list stays, below the ledger
  openFeedLedger(page, userAgeHours(page.range), "#empty-feed-content");
}

/**
 * Builds the list of a user's comments, below the banner, and adds to it as
 * Reddit's loader fetches more. It is a #newSpace, like a post page's, so it
 * shares that page's styles, score filter and SIL icons. Reddit's feed stays
 * in the page below it: see setUserCommentStyles().
 * @param {!Object} sorting See userSorting().
 */
function startUserComments(sorting) {
  setStyles();
  setUserCommentStyles();
  newSpace = makeEl("div");
  newSpace.id = "newSpace";
  setSilRoot(newSpace);
  commentDiv = makeEl("div", "cmtList");
  commentDiv.id = "commentDiv";
  newSpace.append(buildUserCommentBar(sorting), commentDiv);
  document.getElementById("usrBanner").after(newSpace);
  const scan = () => scanUserComments(userAgeHours(sorting.range));
  scan();
  // scanUserComments() only does this after adding comments
  if (postComs.length === 0) applyComFilter();
  // Not delayed, as other scans are: until a new batch is in our list, the
  // elements that load the one after it are near the window, and would do so
  // over and over
  new MutationObserver(scan).observe(document.body, {
    childList: true,
    subtree: true
  });
}

/**
 * The sticky bar above a user's comments: score chart filter, sort orders
 * (each loads Reddit's own page) with Top's time range, the count shown, and
 * the Tor button. addSilCommentToggle() adds to it.
 * @param {!Object} sorting See userSorting().
 * @return {!HTMLDivElement} The bar.
 */
function buildUserCommentBar({ sorts, showRange, range }) {
  const bar = makeEl("div");
  bar.id = "pmComBar";
  const links = makeEl("span", "pmSeg");
  for (const { label, href, selected } of sorts) {
    const link = makeLink(href, label.toLowerCase());
    if (selected) link.setAttribute("aria-current", "page");
    links.appendChild(link);
  }
  const sort = barGroup("Sort", links);
  if (showRange) sort.append(buildRangeSelect(range, "comments"));
  const tor = makeTorButton();
  tor.classList.add("usrTor");
  bar.append(
    makeEl("b", "", "Comments"),
    buildScoreChart(),
    sort,
    buildCommentNote(),
    tor
  );
  return bar;
}

/**
 * Adds every comment in a user's feed that isn't in our list yet.
 * @param {number} ageSpan Hours spanned by the age colors.
 */
function scanUserComments(ageSpan) {
  let added = 0;
  for (const com of document.querySelectorAll(
    "shreddit-feed shreddit-profile-comment"
  )) {
    if (doneComs.has(com)) continue;
    doneComs.add(com);
    // Batches can overlap
    const id = com.getAttribute("comment-id");
    if (id && comLookup.has(id)) continue;
    const rec = buildUserComment(com, ageSpan);
    if (id) comLookup.set(id, rec);
    postComs.push(rec);
    commentDiv.appendChild(rec.el);
    added++;
  }
  // Going on would change the page, which causes another scan
  if (added === 0) return;
  logX(`[+] Reddit Comments - ${added} new, ${postComs.length} in all`);
  applyComFilter();
  addSilCommentToggle();
}

/**
 * Reads what a user's page says about a comment, besides its text.
 * @param {!Element} com The shreddit-profile-comment element.
 * @return {{score: number, ms: number, href: string, sub: string,
 *     title: string, postHref: string, isOp: boolean, replyTo: ?string}}
 *     The score (NaN if not found), time (ms since 1970), link to the
 *     comment, subreddit ("u_<name>" for a post on a user's profile), post's
 *     title and link, whether the user wrote the post too, and whom the
 *     comment answers: null if the post itself, "" if the name is gone.
 */
function userCommentInfo(com) {
  const actions = com.querySelector("shreddit-comment-action-row");
  const time = com.querySelector("faceplate-timeago[ts]");
  const post = com.querySelector("h2 a[href]");
  const href = com.getAttribute("href") || "";
  const [, kind, place] = href.match(/^\/(r|user)\/([^/]+)/) || [];
  let sub = place || "";
  if (kind === "user") sub = `u_${place}`;
  // "<user> replied to <other user>", or "<user> commented"
  const credit = com.querySelector('[id^="poster-info-"]');
  let replyTo = null;
  if (credit) {
    // Its own words only: a name could hold the same text
    const own = [...credit.childNodes].filter(
      (node) => node.nodeType === Node.TEXT_NODE
    );
    if (own.some((node) => /replied to/.test(node.data))) {
      const names = credit.querySelectorAll('a[href^="/user/"]');
      replyTo = names.length > 1 ? names[1].textContent.trim() : "";
    }
  }
  return {
    score: actions ? numAttr(actions, "score") : NaN,
    ms: parseStamp((time && time.getAttribute("ts")) || ""),
    href,
    sub,
    title: post ? post.textContent.trim() : "",
    postHref: post ? post.getAttribute("href") : href,
    isOp: !!com.querySelector("shreddit-comment-author-modifier-icon[op]"),
    replyTo
  };
}

/**
 * Rebuilds one of a user's comments in our layout. Its div has the subreddit
 * the user style masks by, but never the author: that would hide everything
 * on a masked user's page.
 * @param {!Element} com The shreddit-profile-comment element.
 * @param {number} ageSpan Hours spanned by the age colors.
 * @return {!Object} The comment's record (see postComs), not yet in it.
 */
function buildUserComment(com, ageSpan) {
  const info = userCommentInfo(com);
  const rec = {
    el: makeEl("div", "cmt"),
    body: makeEl("div", "cmtBody"),
    // Replies aren't listed
    kids: null,
    score: isNaN(info.score) ? 0 : info.score,
    order: postComs.length,
    ms: info.ms,
    parent: null
  };
  setDataAttr(rec.el, "subreddit", info.sub);
  const text = com.querySelector('[id$="-post-rtjson-content"]');
  rec.body.append(
    buildUserCommentHead(rec, info, ageSpan),
    buildCommentText(text, "[no text found]")
  );
  rec.el.appendChild(rec.body);
  return rec;
}

/**
 * Builds the header row of one of a user's comments: fold toggle, score, age,
 * subreddit, the post's title, OP tag, whom it answers, and a link to the
 * comment in its post.
 * @param {!Object} rec The comment's record.
 * @param {!Object} info See userCommentInfo().
 * @param {number} ageSpan Hours spanned by the age colors.
 * @return {!HTMLDivElement} The row.
 */
function buildUserCommentHead(rec, info, ageSpan) {
  const head = makeEl("div", "cmtHead usrHead");
  head.append(buildFoldToggle(rec), buildScoreChip(info.score));
  if (!isNaN(info.ms)) {
    const hours = (Date.now() - info.ms) / 3.6e6;
    const colors = colorStyle(gradStyle(hours / ageSpan));
    head.appendChild(makeChip(fmtAge(hours), colors, fmtDate(info.ms), true));
  }
  if (info.sub) {
    const sub = makeLink(`/r/${info.sub}/`, `r/${info.sub}`);
    sub.className = "pmSub";
    head.appendChild(sub);
  }
  const title = info.title || "(no title)";
  const post = makeLink(commentsUrl(info.postHref), title);
  post.className = "usrPost";
  post.title = title;
  head.appendChild(post);
  if (info.isOp) {
    const tag = makeTag("OP", "pmOp");
    tag.title = "Also wrote the post";
    head.appendChild(tag);
  }
  if (info.replyTo !== null) {
    const reply = makeEl("span", "usrReply", "replied to ");
    reply.appendChild(userLink(info.replyTo, "cmtAuth"));
    head.appendChild(reply);
  }
  const context = makeLink(commentsUrl(info.href), "context");
  context.className = "usrContext";
  context.title = "This comment in its post";
  head.appendChild(context);
  return head;
}

/**
 * Adds the styles of a user's list of comments that differ from a post
 * page's, and hides Reddit's feed. Two parts of the feed stay, just below our
 * list, for more comments to load when they scroll into view: its loader, and
 * the elements around the last few comments of each batch, whose name says
 * they do the same. Those are shrunk to a line, without the comment.
 */
function setUserCommentStyles() {
  const trigger = "shreddit-feed-load-more-observer";
  const style = document.createElement("style");
  style.textContent = `
    shreddit-feed > :not(
      faceplate-partial, faceplate-batch, ${trigger}, #empty-feed-content
    ),
    shreddit-feed > faceplate-batch > :not(${trigger}),
    shreddit-feed ${trigger} > * {
        display: none ! important;
    }
    shreddit-feed ${trigger} { display: block; height: 1px; }
    ${selectStyles()}
    /* Below the banner, which is pinned too */
    #newSpace #pmComBar { top: 36px; }
    #newSpace { padding-bottom: 10px; }
    #pmComBar .usrTor { margin-left: auto; }
    /* Reddit's page gives these a margin and a taller box */
    #pmComBar .ldgSelect { margin: 0 0 0 3px; min-height: 0; }
    /* One line: a long title is cut short, nothing else is */
    .usrHead { white-space: nowrap; }
    .usrHead > * { flex: none; }
    #newSpace .usrPost {
        flex: 0 1 auto; min-width: 0; overflow: hidden;
        text-overflow: ellipsis; font-weight: 600; color: #1a1a1a;
    }
    .usrReply { color: #888; }
    #newSpace .usrContext { font-size: 11px; }
  `;
  document.head.appendChild(style);
}

/**
 * Builds the banner: avatar, name, cake day, karma and tabs. What the page
 * doesn't hold yet is added once it does.
 * @param {{name: string, tab: string}} user See userPageInfo().
 * @return {!HTMLDivElement} The banner.
 */
function buildUserBanner(user) {
  const banner = makeEl("div");
  banner.id = "usrBanner";
  const tabs = makeEl("span", "usrTabs");
  for (const [tab, label] of userTabs) {
    const link = makeLink(userTabUrl(user.name, tab), label);
    if (tab === user.tab) link.setAttribute("aria-current", "page");
    tabs.appendChild(link);
  }
  // One place for each value, so they keep their order however late they are
  const slots = {};
  for (const key of ["avatar", "display", "cakeDay", "karma"]) {
    slots[key] = makeEl("span", "usrSlot");
  }
  banner.append(
    slots.avatar,
    makeEl("b", "usrName", `u/${user.name}`),
    slots.display,
    slots.cakeDay,
    slots.karma,
    tabs
  );
  fillUserBanner(slots, user.name, 0);
  return banner;
}

/**
 * Fills in the banner's values from Reddit's page, trying again for a while
 * for those not found. Reddit's own copies may be hidden by then: only their
 * text and attributes are read.
 * @param {!Object<string, !HTMLElement>} slots The banner's empty places, by
 *     value; see buildUserBanner().
 * @param {string} name The user's name.
 * @param {number} tries How many times this was tried already.
 */
function fillUserBanner(slots, name, tries) {
  const parts = {
    avatar: userAvatar,
    display: () => userDisplayName(name),
    cakeDay: userCakeDay,
    karma: userKarma
  };
  const missing = [];
  for (const key of Object.keys(parts)) {
    if (slots[key].hasChildNodes()) continue;
    const found = parts[key]();
    if (found) slots[key].append(...found);
    else missing.push(key);
  }
  if (missing.length === 0) return;
  if (tries >= userTriesMax) {
    logX(`[x] Reddit Comments - Not found: ${missing.join(", ")}`);
    return;
  }
  setTimeout(() => fillUserBanner(slots, name, tries + 1), 1000);
}

/**
 * Finds the user's picture.
 * @return {?Array<!Node>} The banner's copy, or null if not found.
 */
function userAvatar() {
  const icon = document.querySelector("img#profile-icon");
  const src = icon && icon.getAttribute("src");
  if (!src) return null;
  const img = makeEl("img", "usrAvatar");
  img.src = src;
  img.alt = "";
  return [img];
}

/**
 * Finds the name the user chose to show.
 * @param {string} name The user's real name.
 * @return {?Array<!Node>} The name, empty if it is just the real one, or
 *     null if not found.
 */
function userDisplayName(name) {
  const h1 = document.querySelector('h1[data-testid="profile-display-name"]');
  const text = h1 ? h1.textContent.replace(/\s+/g, " ").trim() : "";
  if (!text) return null;
  // An empty text node still marks the value as found
  const isSame = text.toLowerCase() === name.toLowerCase();
  return [document.createTextNode(isSame ? "" : text)];
}

/**
 * Finds the day the user joined.
 * @return {?Array<!Node>} The date, or null if not found.
 */
function userCakeDay() {
  const time = document.querySelector('time[data-testid="cake-day"]');
  const ms = time ? Date.parse(time.getAttribute("datetime")) : NaN;
  if (isNaN(ms)) return null;
  // The date is given as midnight UTC: local time could be the day before
  const date = new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  });
  const el = makeEl("span", "", `Joined ${date}`);
  el.title = `Cake day, ${fmtAge((Date.now() - ms) / 3.6e6)} ago`;
  return [el];
}

/**
 * Finds the user's karma, which Reddit gives in the hover text of the total,
 * eg "84923 post karma, 13692 comment karma".
 * @return {?Array<!Node>} The two numbers with their labels, or null if not
 *     found.
 */
function userKarma() {
  const total = document.querySelector('[data-testid="karma-number"]');
  const tip = total && total.closest("faceplate-tooltip");
  if (!tip) return null;
  const read = (kind) => {
    const found = tip.textContent.match(
      new RegExp(`(-?[\\d,]+)\\s+${kind}\\s+karma`)
    );
    return found ? Number(found[1].replace(/,/g, "")) : NaN;
  };
  const post = read("post");
  const comment = read("comment");
  if (isNaN(post) || isNaN(comment)) return null;
  return [
    makeChip(fmtFull(post), countStyle(post / postKarmaScale), "Post karma"),
    " post",
    makeChip(
      fmtFull(comment),
      countStyle(comment / commentKarmaScale),
      "Comment karma"
    ),
    " comment karma"
  ].map((part) =>
    typeof part === "string" ? document.createTextNode(part) : part
  );
}

/** Adds the banner's styles, and hides what it replaces of Reddit's page. */
function setUserStyles() {
  const style = document.createElement("style");
  style.textContent = `
    ${blockerStyles()}
    ${feedSurroundings} {
        display: none ! important;
    }
    ${chipStyles()}
    /* Above the ledger, whose own bar is pinned below this */
    #usrBanner {
        position: sticky; top: 0; z-index: 4; box-sizing: border-box;
        display: flex; align-items: center; gap: 12px;
        height: 36px; padding: 0 10px; white-space: nowrap;
        background: white; color: #1a1a1a; border-bottom: 1px solid #ccc;
        font: 13px/1.35 system-ui, sans-serif;
    }
    .usrSlot { display: inline-flex; align-items: center; gap: 4px; }
    .usrSlot:empty { display: none; }
    /* Full-length avatars are tall: show the head */
    .usrAvatar {
        display: block; width: 30px; height: 30px; margin: 0;
        border-radius: 4px; object-fit: cover; object-position: top;
    }
    .usrName { font-size: 15px; }
    .usrNote { padding: 10px; font: 14px/1.35 system-ui, sans-serif; }
    .usrTabs {
        display: inline-flex; border: 1px solid #999; border-radius: 3px;
        overflow: hidden;
    }
    #usrBanner .usrTabs a {
        padding: 1px 12px; color: #1a1a1a; background: white;
        text-decoration: none;
    }
    #usrBanner .usrTabs a + a { border-left: 1px solid #999; }
    #usrBanner .usrTabs a:hover { background: #e0e6ff; }
    #usrBanner .usrTabs a[aria-current] { background: #333; color: white; }
  `;
  document.head.appendChild(style);
}

/* -------------------------------------------------------------------
 * Ledger: listing pages as a table-like list, one row per post
 * - Front page (New layout), in both of Reddit's views (Card and Compact).
 *   Reddit's feed stays in the page with its posts hidden, so its loader
 *   sits just below the last row and still fetches more posts when
 *   scrolled into view.
 * - Subreddit pages and users' Posts tabs (New layout), the same way. On
 *   the latter, copies of a post share one row (see mergeCopies()).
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
// Upvote ratio at the far (red) end of the Up% colors; lower ratios are red
const upMin = 0.5;
// Up% colors: light green at 100%, yellow at 75%, red at 50%
const upColors = [
  [144, 238, 144],
  [255, 255, 0],
  [255, 0, 0]
];
// Row height slider: from very dense to tall enough to see thumbnails well
const rowHeightKey = "redditLedgerRowHeight";
const rowHeightRange = { min: 34, max: 124, step: 2, value: 62 };
// Height in pixels of one line of a row's title, for the styles and for
// working out how many lines fit
const titleLineHeight = 17.55;
// Icons ahead of the titles of media posts. `color` is for the icon's link,
// so also for its count; a shape uses it too unless its class says otherwise.
// Shapes are [SVG tag, attributes] on a grid `width` by 16, drawn 1:1.
const mediaIcons = {
  // A framed picture: a hill and the sun
  image: {
    color: "#1a66c9",
    width: 16,
    shapes: [
      [
        "rect",
        { x: 1, y: 2, width: 14, height: 12, rx: 1.5, class: "ldgIconLine" }
      ],
      ["circle", { cx: 5, cy: 5.9, r: 1.4 }],
      ["path", { d: "M2.5 12.5l3.5-3.5 2 2 3-4 2.5 3v2.5z" }]
    ]
  },
  // A film reel: a disc with five holes, and the end of the film
  video: {
    color: "#c24e00",
    width: 16,
    shapes: [
      ["path", { d: reelPath(7.5, 8, 7), "fill-rule": "evenodd" }],
      ["path", { d: "M7.5 14.3h8", class: "ldgIconLine" }]
    ]
  },
  // Both: the picture's frame stops short of a smaller reel in its corner
  mixed: {
    color: "#8a4a9e",
    width: 21,
    shapes: [
      [
        "path",
        {
          d: "M8.7 12H2.5A1.5 1.5 0 0 1 1 10.5V2.5A1.5 1.5 0 0 1 2.5 1H12.5A1.5 1.5 0 0 1 14 2.5V3.3",
          class: "ldgIconLine ldgIconImage"
        }
      ],
      ["circle", { cx: 4.7, cy: 4.6, r: 1.3, class: "ldgIconImage" }],
      ["path", { d: "M2.5 10.5l3.3-3.7 2.9 3.2v0.5z", class: "ldgIconImage" }],
      [
        "path",
        {
          d: reelPath(15, 9.7, 5.8),
          "fill-rule": "evenodd",
          class: "ldgIconVideo"
        }
      ]
    ]
  }
};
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
  { label: "Age", key: "age", cls: "ldgR", width: "62px" },
  {
    label: "Subreddit",
    key: "sortSub",
    cls: "ldgR ldgColSub",
    width: "130px",
    hideWith: "ldgNoSub"
  },
  { label: "", key: null, cls: "", width: "calc(var(--ldgThumbW) + 6px)" },
  { label: "Title", key: "sortTitle", cls: "", width: "minmax(0, 1fr)" },
  {
    label: "Author",
    key: "sortAuthor",
    cls: "ldgColAuth",
    width: "140px",
    hideWith: "ldgNoAuth"
  }
];
// The ledger's parts, once built
const ledger = { root: null, bar: null, hdr: null, rows: null };
// What the page is: set by openFeedLedger() or startListingLedger(). Holds
// name (shown in the bar), sorts (choices for the sort drop-down: label,
// href, selected), showRange (whether to offer Top's time ranges), range
// (the current "t" value, or "") and openMax (the most tabs the "Open all" /
// "Open 25" buttons open per click: Infinity for every row shown, 0 for no
// buttons). Pages with bookmark rows also have markFrom: the number of posts
// before the first one on the page. isUser is true for a user's posts, which
// all have the same author.
let ledgerPage = null;
// Tabs per click on pages that keep loading more posts
const openBatchSize = 25;
// Posts between bookmark rows
const bookmarkEvery = 25;
// Copies of a post are at most this far apart, in ms: an hour
const copyMaxGap = 3.6e6;
// What a title key leaves out: punctuation, invisible characters, and ASCII
// marks that Unicode calls symbols. Built from a string for jshint, as
// silEmojiRun is.
const titleKeySkips = new RegExp("[\\p{P}\\p{Cf}\\uFE0F`^~|]", "gu");
// Reddit's video player in a post
const playerSelector = "shreddit-player, shreddit-player-2";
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
  // Feeds mixing every subreddit don't get the "Open 25" buttons
  const isMixed = !sub || /^(popular|all)$/i.test(sub[1]);
  const page = {
    name,
    sorts: feedSortChoices(),
    showRange: /\/top\/?$/.test(window.location.pathname),
    range: pageRange(),
    openMax: isMixed ? 0 : openBatchSize
  };
  if (!isMixed) page.markFrom = startCount();
  openFeedLedger(page, topRangeHours[page.range] || topRangeHours.day);
  return true;
}

/**
 * Builds the ledger for a New layout feed, and adds rows as Reddit's loader
 * fetches more posts.
 * @param {!Object} page The page details (see ledgerPage).
 * @param {number} ageHours Hours spanned by the age colors.
 * @param {string=} keep Selector for a part of the feed to leave shown,
 *     besides its loader.
 */
function openFeedLedger(page, ageHours, keep) {
  ledgerPage = page;
  ledgerAgeHours = ageHours;
  logX(`[1] Reddit Comments - Building ledger, age scale ${ledgerAgeHours}h`);
  // Hide Reddit's posts and add our rows in one go, so the feed's loader
  // never shows at the top of the page and loads posts too early
  setLedgerStyles(`${feedSurroundings},
    shreddit-feed > :not(faceplate-partial${keep ? ", " + keep : ""})`);
  buildLedger();
  scanFeed();
  if (ledgerIds.size === 0) {
    // scanFeed() only does this after adding rows
    updateLedgerColumns();
    applyLedgerFilters();
  }
  // New posts arrive as Reddit's loader fetches them
  new MutationObserver(scheduleFeedScan).observe(document.body, {
    childList: true,
    subtree: true
  });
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
  // Each name once, even if given twice
  const names = [];
  for (const n of spec.split("+")) {
    const seen = names.some((x) => x.toLowerCase() === n.toLowerCase());
    if (n && !seen) names.push(n);
  }
  const base = names.join("+");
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
    range: pageRange(),
    openMax: Infinity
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
 * Reddit's own.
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
    const link = makeLink(a.href, text);
    link.className = "ldgPage";
    nav.appendChild(link);
  }
  return nav;
}

/**
 * The number of posts before this page's first one: the "count" URL
 * parameter, which Reddit only honors along with "after".
 * @return {number} The count, or 0 when starting from the top.
 */
function startCount() {
  const params = new URLSearchParams(window.location.search);
  if (!params.get("after")) return 0;
  const count = parseInt(params.get("count"), 10);
  return count > 0 ? count : 0;
}

/**
 * Adds a thin row linking to this listing from the last added post on, if
 * the number of posts so far is a multiple of bookmarkEvery.
 * @param {string} id The last added post's ID, eg "t3_1g0c767".
 */
function addBookmarkRow(id) {
  if (ledgerPage.markFrom === undefined || !/^t3_/.test(id)) return;
  const count = ledgerPage.markFrom + ledgerIds.size;
  if (count % bookmarkEvery !== 0) return;
  const url = new URL(window.location.href);
  url.hash = "";
  url.searchParams.delete("before");
  url.searchParams.set("count", count);
  url.searchParams.set("after", id);
  const row = makeEl("div", "ldgMark");
  row.append(
    makeLink(
      url.href,
      `Bookmark /${ledgerPage.name} at this point (image ${count})`
    )
  );
  ledger.rows.appendChild(row);
}

/**
 * Where bookmark rows have no shown post between them (eg all were opened by
 * "Open 25"), shows only the last of them.
 * @param {!Array<!HTMLDivElement>} shownRows The post rows shown.
 */
function updateBookmarkRows(shownRows) {
  const shown = new Set(shownRows);
  let prev = null;
  for (const el of ledger.rows.children) {
    if (el.classList.contains("ldgMark")) {
      if (prev) prev.classList.add("ldgHidden");
      el.classList.remove("ldgHidden");
      prev = el;
    } else if (shown.has(el)) {
      prev = null;
    }
  }
}

/** Builds the (empty) ledger at the top of the page, below any banner. */
function buildLedger() {
  ledger.root = document.createElement("div");
  ledger.root.id = "ldgRoot";
  if (ledgerPage.isUser) setSilRoot(ledger.root);
  ledger.bar = buildLedgerBar();
  ledger.hdr = buildLedgerHeader();
  ledger.rows = document.createElement("div");
  ledger.rows.id = "ldgRows";
  ledger.root.append(ledger.bar, ledger.hdr, ledger.rows);
  const banner = document.getElementById("usrBanner");
  if (banner) banner.after(ledger.root);
  else document.body.prepend(ledger.root);
  setRowHeight(savedRowHeight());
  // The bar's height changes after this: parts of it are hidden once the
  // rows are in (eg the Up% strip, the reset button), and it wraps onto
  // more lines in narrow windows
  new ResizeObserver(placeLedgerHeader).observe(ledger.bar);
}

/**
 * Keeps the sticky control bar just below the (sticky) banner of a user page,
 * if there is one, and the sticky column header just below the bar.
 */
function placeLedgerHeader() {
  const banner = document.getElementById("usrBanner");
  const top = banner ? banner.offsetHeight : 0;
  ledger.bar.style.top = top + "px";
  ledger.hdr.style.top = top + ledger.bar.offsetHeight + "px";
}

/**
 * Builds the control bar: age and Up% filters, row height, the toggle for the
 * SIL icons (user pages only), post count, reset button, and Tor button.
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
  if (ledgerPage.showRange) {
    bar.append(buildRangeSelect(ledgerPage.range, "posts"));
  }
  bar.append(ageLegend, upLegend, height);
  if (ledgerPage.isUser) bar.append(buildSilToggle());
  bar.append(note);
  if (ledgerPage.openMax > 0) bar.append(buildOpenAll());
  bar.append(reset, tor);
  return bar;
}

/**
 * Builds the "Open all: [Content] [Comments]" buttons, which open a
 * background tab for each row shown, in the order shown. On pages that keep
 * loading posts they read "Open 25:" and open the first 25 rows, or however
 * many are shown. The label and hover text are kept current by
 * updateOpenAll().
 * @return {!HTMLSpanElement} The buttons, with their label.
 */
function buildOpenAll() {
  const group = document.createElement("span");
  group.id = "ldgOpenAll";
  group.className = "ldgGroup";
  const label = makeEl("span", "", "Open all:");
  label.id = "ldgOpenLabel";
  group.append(label);
  group.append(
    makeOpenAllButton("content", "Content", (ev) => openAllRows("content", ev))
  );
  group.append(
    makeOpenAllButton("comments", "Comments", (ev) =>
      openAllRows("comments", ev)
    )
  );
  group.append(buildTabHelp("ledger"));
  return group;
}

/**
 * Builds the (?) icon after the "Open all" buttons. Its note, on how to
 * make Firefox move to the next tab (not back here) when one of the opened
 * tabs is closed, shows while the mouse is over the icon; a click keeps it
 * open until its [x] is clicked.
 * @param {string} order Where the tabs' order comes from, eg "ledger".
 * @return {!HTMLSpanElement} The icon and its note.
 */
function buildTabHelp(order) {
  const wrap = makeEl("span", "ldgHelpWrap");
  const icon = makeEl("span", "ldgHelp", "?");
  const box = makeEl("div", "ldgHelpBox");
  const close = makeEl("span", "ldgHelpX", "×");
  close.title = "Close";
  const code = (text) => makeEl("code", "", text);
  const para = (...kids) => {
    const p = makeEl("p");
    p.append(...kids);
    return p;
  };
  const list = makeEl("ul");
  const item = (...kids) => {
    const li = makeEl("li");
    li.append(...kids);
    list.appendChild(li);
  };
  item(code("true"), " (default): closing one returns to this page.");
  item(
    code("false"),
    ": closing one moves to the tab on its right, or on its left if it " +
      "was the last tab."
  );
  box.append(
    close,
    makeEl("b", "", "Closing the opened tabs"),
    para(
      "Tabs open in the background, right after this one, in " +
        order +
        " order. When you close one, Firefox goes back to this page, " +
        "because this page opened it."
    ),
    para(
      "To change that, open ",
      code("about:config"),
      " in the address bar and set ",
      code("browser.tabs.selectOwnerOnClose"),
      ":"
    ),
    list,
    para(
      "The setting applies to every tab in Firefox, not just these. " +
        "Only the tab you return to after closing one is affected."
    )
  );
  icon.addEventListener("click", () => {
    wrap.classList.toggle("ldgPinned");
    fitHelpBox(box);
  });
  wrap.addEventListener("mouseenter", () => fitHelpBox(box));
  // Closing hides the note even while the mouse is still over it
  close.addEventListener("click", () => {
    wrap.classList.remove("ldgPinned");
    wrap.classList.add("ldgShut");
  });
  wrap.addEventListener("mouseleave", () => wrap.classList.remove("ldgShut"));
  wrap.append(icon, box);
  return wrap;
}

/**
 * Keeps a shown note inside the window: it opens below its icon, and
 * moves left as far as needed to keep its right edge on screen.
 * @param {!HTMLDivElement} box The note.
 */
function fitHelpBox(box) {
  box.style.left = "";
  const rect = box.getBoundingClientRect();
  // Hidden (zero size): nothing to fit
  if (!rect.width) return;
  const margin = 8;
  const over = rect.right - (document.documentElement.clientWidth - margin);
  if (over > 0) {
    box.style.left = -Math.min(over, rect.left - margin) + "px";
  }
}

/**
 * Builds one "Open all" button.
 * @param {string} kind "content" or "comments" (sets its color).
 * @param {string} text The button text.
 * @param {function(!MouseEvent)} open Click handler: opens the tabs.
 * @return {!HTMLButtonElement} The button.
 */
function makeOpenAllButton(kind, text, open) {
  const but = document.createElement("button");
  but.type = "button";
  but.className = "ldgOpen";
  but.dataset.kind = kind;
  but.textContent = text;
  but.addEventListener("click", open);
  return but;
}

/**
 * Every post's row, without the bookmark rows between them.
 * @return {!Array<!HTMLDivElement>} The rows, in display order.
 */
function ledgerPostRows() {
  return [...ledger.rows.querySelectorAll(".ldgRow")];
}

/**
 * The rows currently shown: not hidden by a filter or the user style.
 * @return {!Array<!HTMLDivElement>} The rows, in display order.
 */
function shownLedgerRows() {
  return ledgerPostRows().filter((row) => row.offsetParent !== null);
}

/**
 * Updates the "Open all" / "Open 25" buttons for the number of rows shown:
 * hover text, and (on pages that keep loading posts) the number in the label.
 * @param {number} shown Rows shown.
 */
function updateOpenAll(shown) {
  const label = document.getElementById("ldgOpenLabel");
  // No buttons on this page
  if (!label) return;
  const isBatch = ledgerPage.openMax !== Infinity;
  const count = Math.min(shown, ledgerPage.openMax);
  if (isBatch) label.textContent = `Open ${count}:`;
  for (const but of document.querySelectorAll("#ldgOpenAll .ldgOpen")) {
    but.disabled = count === 0;
    if (but.dataset.kind === "content") {
      but.title =
        `Open ${count} tabs, one for each post's content. ` +
        "Some content may require the tab to be the post's comment page";
    } else {
      but.title = `Open ${count} tabs, one for each post below`;
    }
    if (isBatch) {
      but.title += `. Takes the first ${count} posts, then hides their rows`;
    }
  }
}

/**
 * Opens a background tab for each row shown, up to ledgerPage.openMax, in
 * ledger order (so as sorted): its content (where the thumbnail links) or
 * its comments. Violentmonkey puts each new tab right after this one, so
 * they are opened last row first.
 * On pages that keep loading posts the opened rows are then hidden, which
 * brings Reddit's loader closer to the window, so it fetches more.
 * @param {string} kind "content" or "comments".
 * @param {!MouseEvent} ev The click.
 */
function openAllRows(kind, ev) {
  const isBatch = ledgerPage.openMax !== Infinity;
  // A double click would open the next batch as well
  if (isBatch && ev.detail > 1) return;
  const key = kind === "content" ? "openContent" : "openComments";
  const rows = shownLedgerRows()
    .slice(0, ledgerPage.openMax)
    .filter((row) => row.dataset[key]);
  for (const row of [...rows].reverse()) openBackgroundTab(row.dataset[key]);
  logX(`[+] Reddit Comments - Opened ${rows.length} ${kind} tabs`);
  if (!isBatch) return;
  for (const row of rows) row.classList.add("ldgOpened");
  applyLedgerFilters();
}

/**
 * Opens a URL in a background tab next to this one. Without
 * GM_openInTab (eg in a test page) falls back to window.open.
 * @param {string} url The address.
 */
function openBackgroundTab(url) {
  if (typeof GM_openInTab === "function") {
    GM_openInTab(url, { active: false, insert: true });
  } else {
    window.open(url, "_blank");
  }
}

/**
 * Builds a drop-down of Top's time ranges (hour to all). Picking one loads
 * the first page of this listing with that range in the "t" URL parameter,
 * which also sets the age scale (see pageRange).
 * @param {string} range The current time range; "" for Reddit's usual one.
 * @param {string} what What is listed: "posts" or "comments".
 * @return {!HTMLSelectElement} The drop-down.
 */
function buildRangeSelect(range, what) {
  const url = new URL(window.location.href);
  const current = range || "day";
  const select = document.createElement("select");
  select.id = "ldgRange";
  select.className = "ldgSelect";
  select.title = `Top ${what} of the past...`;
  for (const span of Object.keys(topRangeHours)) {
    const opt = document.createElement("option");
    opt.value = span;
    opt.textContent = span[0].toUpperCase() + span.slice(1);
    opt.selected = span === current;
    select.appendChild(opt);
  }
  loadOnPick(select, () => {
    // Back to the first page (Old layout paging parameters)
    for (const key of ["count", "after", "before"]) {
      url.searchParams.delete(key);
    }
    url.searchParams.set("t", select.value);
    return url.href;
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
  loadOnPick(select, () => select.value);
  return select;
}

/**
 * Makes picking from a drop-down menu load a page.
 * @param {!HTMLSelectElement} select The menu, showing the current choice.
 * @param {function(): string} findUrl Returns the address for the new choice.
 */
function loadOnPick(select, findUrl) {
  const current = select.value;
  // The Back button can bring this page back as it was left: it should show
  // the choice it was loaded with
  const reset = () => {
    select.value = current;
  };
  select.addEventListener("change", () => {
    window.addEventListener("pagehide", reset, { once: true });
    window.location.href = findUrl();
  });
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
 * Leaves out the Subreddit column when every row is from one subreddit
 * (except on a user's page, where nothing else would name it), the Author
 * column on a user's page, and the Up% column (and its filter) when no row
 * has an upvote ratio (Old layout listings don't give one).
 */
function updateLedgerColumns() {
  const rows = ledgerPostRows();
  const subs = new Set(rows.map((row) => row.dataset.sortSub));
  const anyRatio = rows.some((row) => !isNaN(parseFloat(row.dataset.ratio)));
  const isUser = !!ledgerPage.isUser;
  ledger.root.classList.toggle("ldgNoSub", subs.size <= 1 && !isUser);
  ledger.root.classList.toggle("ldgNoAuth", isUser);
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
      addBookmarkRow(info.id);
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
 * Reduces a title to what is compared to find copies of a post: case,
 * spacing and punctuation don't count. Words like "[OC]" do, and so do emoji
 * and math signs.
 * @param {string} title The title.
 * @return {string} The key, or "" for an empty title.
 */
function titleKey(title) {
  const text = title.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const key = text.replace(titleKeySkips, "");
  // Nothing but punctuation, eg "?!": compare that
  return key || text;
}

/**
 * Finds the posts that are copies of one another: same title key, and no
 * more than copyMaxGap from another post of the group. So a chain of copies
 * can span more than that. Posts without a title or time are never copies.
 * @param {!Array<!Object>} posts The posts, each with key (see titleKey),
 *     time (ms since 1970, or NaN) and score. Not changed.
 * @return {!Array<!Array<!Object>>} The groups of two or more posts, each
 *     with the highest score first; on a tie, the earliest post.
 */
function groupCopies(posts) {
  const byKey = new Map();
  for (const post of posts) {
    if (!post.key || isNaN(post.time)) continue;
    if (!byKey.has(post.key)) byKey.set(post.key, []);
    byKey.get(post.key).push(post);
  }
  const groups = [];
  for (const same of byKey.values()) {
    same.sort((a, b) => a.time - b.time);
    let group = [];
    let last = -Infinity;
    for (const post of same) {
      if (post.time - last > copyMaxGap) {
        group = [];
        groups.push(group);
      }
      group.push(post);
      last = post.time;
    }
  }
  const several = groups.filter((group) => group.length > 1);
  // Sorting is stable, so equal scores stay in order of time
  for (const group of several) group.sort((a, b) => b.score - a.score);
  return several;
}

/**
 * Shows one row for each group of copies, on a user's page: the best one that
 * the user style doesn't hide (masked subreddit), with a marker. The others
 * get a class of their own, which the filters leave alone. Works from scratch
 * each time, as a post that arrives later can join a group or lead it. But a
 * row selected for SIL stays the one shown, even if a better copy arrives:
 * the clipboard holds that post, and only its own icon can take it out.
 */
function mergeCopies() {
  const rows = ledgerPostRows();
  for (const mark of ledger.rows.querySelectorAll(".ldgCopies")) mark.remove();
  for (const row of rows) row.classList.remove("ldgCopy");
  const groups = groupCopies(
    rows.map((row) => ({
      row,
      key: row.dataset.titleKey,
      time: parseFloat(row.dataset.time),
      score: Number(row.dataset.score)
    }))
  );
  if (groups.length === 0) return;
  // With our own reasons to hide a row turned off, what's left is masking
  ledger.root.classList.add("ldgProbe");
  const masked = new Set(
    rows.filter((row) => getComputedStyle(row).display === "none")
  );
  ledger.root.classList.remove("ldgProbe");
  for (const group of groups) {
    const copies = group.map((post) => post.row);
    // Once a copy was opened by "Open 25", the others shouldn't show up
    const lead =
      copies.find((row) => row.classList.contains("ldgOpened")) ||
      copies.find((row) => row.querySelector(".silPick[aria-pressed=true]")) ||
      copies.find((row) => !masked.has(row)) ||
      copies[0];
    const others = copies.filter((row) => row !== lead);
    for (const row of others) row.classList.add("ldgCopy");
    const mark = buildCopiesTag(others, masked);
    lead.querySelector(".ldgTitleLink").after(mark);
  }
}

/**
 * Builds the marker of a row that stands for several copies of a post: how
 * many there are, eg "x3", with the hidden ones listed in the hover text.
 * @param {!Array<!HTMLDivElement>} others The hidden copies' rows.
 * @param {!Set<!HTMLDivElement>} masked Rows hidden by the user style.
 * @return {!HTMLSpanElement} The marker.
 */
function buildCopiesTag(others, masked) {
  const mark = makeEl("span", "ldgCopies", `x${others.length + 1}`);
  const lines = others.map((row) => {
    const { subreddit, score, comments, age } = row.dataset;
    const parts = [
      `r/${subreddit}`,
      `${fmtFull(Number(score))} points`,
      `${fmtFull(Number(comments))} comments`,
      `${fmtAge(Number(age))} old`
    ];
    if (masked.has(row)) parts.push("masked");
    return parts.join(", ");
  });
  mark.title = ["Also posted as:", ...lines].join("\n");
  return mark;
}

/**
 * Reads what the ledger shows from a New layout post.
 * @param {!Element} post The shreddit-post element.
 * @return {!Object} The post: id, score, coms, ratio (NaN if unknown),
 *     time (ms since 1970), hours (age), title, sub, author, domain,
 *     permalink, contentHref, type (as in post-type), thumb (image URL or
 *     null), media (see postMedia), flair, tags (eg ["spoiler"]), and post
 *     (the element).
 */
function postFromShreddit(post) {
  const attr = (key) => post.getAttribute(key) || "";
  const tags = [];
  if (post.hasAttribute("spoiler")) tags.push("spoiler");
  const flair = post.querySelector("shreddit-post-flair");
  const stamp = attr("created-timestamp");
  return {
    id: attr("id") || attr("permalink"),
    score: Number(attr("score")) || 0,
    coms: Number(attr("comment-count")) || 0,
    ratio: parseFloat(attr("upvote-ratio")),
    time: parseStamp(stamp),
    hours: postAgeHours(stamp),
    title: attr("post-title"),
    sub: attr("subreddit-name"),
    author: attr("author"),
    domain: attr("domain"),
    permalink: attr("permalink"),
    contentHref: attr("content-href"),
    type: attr("post-type"),
    thumb: postThumbnail(post),
    media: mediaFromShreddit(post),
    flair: flair ? flair.textContent.replace(/\s+/g, " ").trim() : "",
    tags,
    post
  };
}

/**
 * Reads what the ledger shows from an Old layout post, mostly from its
 * data-* attributes. The Old layout has no upvote ratio.
 * @param {!HTMLDivElement} thing The post's div.thing.
 * @return {!Object} The post (see postFromShreddit), without the element.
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
    time: Number(d.timestamp),
    hours: (Date.now() - Number(d.timestamp)) / 3.6e6,
    title: titleLink ? titleLink.textContent.trim() : "",
    sub: d.subreddit || "",
    author: d.author || "",
    domain: d.domain || "",
    permalink: d.permalink || "",
    contentHref,
    type: thingType(d),
    thumb: img ? img.src : null,
    media: mediaFromThing(thing, contentHref),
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
 * Finds the media of a New layout post.
 * @param {!Element} post The shreddit-post element.
 * @return {?Object} The media (see postMedia).
 */
function mediaFromShreddit(post) {
  const type = post.getAttribute("post-type") || "";
  const player = post.querySelector(playerSelector);
  const slides = post.querySelectorAll('gallery-carousel li[slot^="page-"]');
  const items = [...slides].map((slide) =>
    galleryItemKind(
      imageSources(slide),
      Boolean(slide.querySelector("shreddit-player, shreddit-player-2, video"))
    )
  );
  noteEmptyGallery(type, items, post.id);
  return postMedia({
    type,
    href: post.getAttribute("content-href") || "",
    items,
    playerUrl: (player && playerVideoUrl(player)) || "",
    hasPlayer: Boolean(player)
  });
}

/**
 * Finds the media of an Old layout post. A gallery's items are in the HTML
 * that Reddit keeps, as text, for the post's expand button.
 * @param {!HTMLDivElement} thing The post's div.thing.
 * @param {string} href The post's link, as a full URL.
 * @return {?Object} The media (see postMedia).
 */
function mediaFromThing(thing, href) {
  const type = thingType(thing.dataset);
  let items = [];
  if (type === "gallery" || type === "crosspost") {
    const expando = thing.querySelector(".expando[data-cachedhtml]");
    const html = expando ? expando.dataset.cachedhtml : "";
    // A parsed document is inert: its images aren't loaded
    const doc = new DOMParser().parseFromString(html, "text/html");
    items = [...doc.querySelectorAll(".gallery-tile")].map((tile) =>
      galleryItemKind(imageSources(tile), Boolean(tile.querySelector("video")))
    );
  }
  noteEmptyGallery(type, items, thing.dataset.fullname);
  return postMedia({ type, href, items, playerUrl: "", hasPlayer: false });
}

/**
 * Lists the addresses of the images in an element, including those Reddit
 * hasn't loaded yet.
 * @param {!Element} el The element.
 * @return {!Array<string>} The image URLs.
 */
function imageSources(el) {
  return [...el.querySelectorAll("img")]
    .flatMap((img) => [
      img.getAttribute("src"),
      img.getAttribute("data-lazy-src")
    ])
    .filter(Boolean);
}

/**
 * Logs a gallery whose items weren't found, as Reddit may have changed its
 * page.
 * @param {string} type The post's type.
 * @param {!Array<string>} items The items found.
 * @param {string} id The post's id.
 */
function noteEmptyGallery(type, items, id) {
  if (type !== "gallery" || items.length > 0) return;
  logX(`[x] Reddit Comments - No gallery items found in ${id}`);
}

/**
 * Works out what media a post consists of, if any: Reddit's own images,
 * videos and galleries, or a link to Imgur. Other posts, including text
 * posts with media in the text, have none.
 * @param {!Object} post What is known of the post: type (as in post-type),
 *     href (its link), items (kinds of its gallery items, see
 *     galleryItemKind), playerUrl (its player's video URL, or "") and
 *     hasPlayer (whether it has a video player).
 * @return {?Object} The number of images and videos (GIFs are videos), and
 *     the url to open; null if the post isn't media. A gallery whose items
 *     are unknown counts as one image.
 */
function postMedia({ type, href, items, playerUrl, hasPlayer }) {
  const host = urlHost(href);
  if (/(^|\.)imgur\.com$/.test(host)) {
    return oneMedia(imgurKind(href, hasPlayer), cleanUrl(href));
  }
  if (type === "text" || type === "multi_media") return null;
  if (type === "gallery" || items.length > 0) {
    const videos = items.filter((kind) => kind === "video").length;
    const images = items.length ? items.length - videos : 1;
    return { images, videos, url: galleryUrl(href) };
  }
  if (host === "i.redd.it") {
    const isGif = type === "gif" || urlExtension(href) === "gif";
    return oneMedia(isGif ? "video" : "image", href);
  }
  if (host === "v.redd.it" || type === "video") {
    // The player may only have a streaming playlist, which can't be opened
    if (urlExtension(playerUrl) === "mp4") return oneMedia("video", playerUrl);
    if (host === "v.redd.it") return oneMedia("video", href);
  }
  return null;
}

/**
 * Describes a post with a single image or video.
 * @param {string} kind "image" or "video".
 * @param {string} url The link to open.
 * @return {!Object} The media (see postMedia).
 */
function oneMedia(kind, url) {
  const videos = kind === "video" ? 1 : 0;
  return { images: 1 - videos, videos, url };
}

/**
 * Whether a gallery item is an image or a video. GIFs count as videos.
 * @param {!Array<string>} srcs The URLs of the item's images.
 * @param {boolean} hasPlayer Whether the item holds a video player.
 * @return {string} "image" or "video".
 */
function galleryItemKind(srcs, hasPlayer) {
  const isGif = srcs.some((src) => urlExtension(src) === "gif");
  return hasPlayer || isGif ? "video" : "image";
}

/**
 * Whether an Imgur link is an image or a video. Links without a file
 * extension (albums, Imgur pages) go by whether Reddit shows a player.
 * @param {string} href The link.
 * @param {boolean} hasPlayer Whether the post has a video player.
 * @return {string} "image" or "video".
 */
function imgurKind(href, hasPlayer) {
  const ext = urlExtension(href);
  if (/^(gif|gifv|mp4|webm)$/.test(ext)) return "video";
  return !ext && hasPlayer ? "video" : "image";
}

/**
 * The page showing only a gallery. A crosspost may link to the original
 * post's comments instead, which hold the same id.
 * @param {string} href The post's link.
 * @return {string} The gallery's URL.
 */
function galleryUrl(href) {
  const [, id] = href.match(/\/comments\/(\w+)/) || [];
  return id ? `https://www.reddit.com/gallery/${id}` : href;
}

/**
 * The host name of a URL.
 * @param {string} href The URL.
 * @return {string} The host, or "" if the URL is incomplete or unreadable.
 */
function urlHost(href) {
  try {
    return new URL(href).hostname;
  } catch (e) {
    return "";
  }
}

/**
 * The file extension in a URL's path.
 * @param {string} href The URL.
 * @return {string} The extension in lower case without its dot, or "" if
 *     there is none or the URL is unreadable.
 */
function urlExtension(href) {
  try {
    const [, ext] = new URL(href).pathname.match(/\.(\w+)$/) || [];
    return (ext || "").toLowerCase();
  } catch (e) {
    return "";
  }
}

/**
 * Builds the ledger row for one post. The row is a div carrying
 * data-subreddit, data-author, and data-domain plus a bare domain (as on
 * shreddit-post), so the masking rules in Reddit.user.css can hide it.
 * The domain is left off for text posts (self.<sr>) and for reddit.com
 * (galleries, crossposts). The author is left off on a user's page, or a
 * masked user's own page would be blank.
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
  if (!ledgerPage.isUser) setDataAttr(row, "author", author);
  if (!/^self\.|^reddit\.com$/.test(domain)) {
    setDataAttr(row, "domain", domain);
    if (domain) row.setAttribute("domain", domain);
  }
  Object.assign(row.dataset, {
    score,
    comments: coms,
    ratio,
    age: hours,
    ageFrac: hours / ledgerAgeHours,
    // For finding copies: ages are measured from when each row was built
    time: info.time,
    titleKey: titleKey(info.title),
    sortTitle: title.toLowerCase(),
    sortSub: sub.toLowerCase(),
    sortAuthor: author.toLowerCase(),
    // Targets for the "Open all" buttons
    openContent: thumbTarget(info),
    openComments: comUrl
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
  const subLink = makeLink(`/r/${sub}/`, `r/${sub}`);
  subLink.className = "ldgSub";
  const subCell = ledgerCell(subLink, null);
  subCell.classList.add("ldgSubCell", "ldgColSub");
  row.appendChild(subCell);

  // Thumbnail, linked to the content
  const thumb = makeLink(row.dataset.openContent, "");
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
  if (info.media) titleCell.appendChild(buildMediaTag(info.media));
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
  if (ledgerPage.isUser) addSilRowIcon(info, titleCell);
  row.appendChild(titleCell);

  // Author
  const authLink = makeLink(userTabUrl(author, "submitted"), author);
  authLink.className = "ldgAuth";
  const authCell = ledgerCell(authLink, null);
  authCell.classList.add("ldgColAuth");
  row.appendChild(authCell);
  return row;
}

/**
 * Builds the link to a post's media that goes ahead of its title: an icon
 * for images, videos or both, then the count if there are several.
 * @param {!Object} media The post's media (see postMedia).
 * @return {!HTMLAnchorElement} The link.
 */
function buildMediaTag(media) {
  const { images, videos, url } = media;
  const kind = mediaKind(media);
  const link = makeLink(url, "");
  link.className = `ldgMedia ldgMedia-${kind}`;
  link.title = mediaLabel(media);
  link.setAttribute("aria-label", link.title);
  link.appendChild(mediaSvg(mediaIcons[kind]));
  if (images + videos > 1) link.append(`x${images + videos}`);
  return link;
}

/**
 * Which icon a post's media get.
 * @param {!Object} media The media (see postMedia).
 * @return {string} A key of mediaIcons.
 */
function mediaKind({ images, videos }) {
  if (images > 0 && videos > 0) return "mixed";
  return videos > 0 ? "video" : "image";
}

/**
 * Describes a post's media in words, eg "Gallery: 2 images, 1 video".
 * @param {!Object} media The media (see postMedia).
 * @return {string} The description.
 */
function mediaLabel({ images, videos }) {
  if (images + videos === 1) return videos ? "Video" : "Image";
  const parts = [];
  if (images) parts.push(`${images} image${images > 1 ? "s" : ""}`);
  if (videos) parts.push(`${videos} video${videos > 1 ? "s" : ""}`);
  return "Gallery: " + parts.join(", ");
}

/**
 * Draws a media icon.
 * @param {!Object} icon A value of mediaIcons.
 * @return {!SVGElement} The drawing.
 */
function mediaSvg({ width, shapes }) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} 16`);
  svg.setAttribute("width", width);
  svg.setAttribute("height", 16);
  // The link's label names it
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of shapes) {
    const part = document.createElementNS(ns, tag);
    for (const key of Object.keys(attrs)) part.setAttribute(key, attrs[key]);
    svg.appendChild(part);
  }
  return svg;
}

/**
 * The outline of a film reel: a disc with five holes around its middle, to
 * be filled with the "evenodd" rule.
 * @param {number} cx The center's x.
 * @param {number} cy The center's y.
 * @param {number} r The disc's radius.
 * @return {string} The path's `d` attribute.
 */
function reelPath(cx, cy, r) {
  const circle = (x, y, size) => {
    const [left, top, radius] = [x - size, y, size].map((n) => n.toFixed(2));
    const width = (2 * size).toFixed(2);
    const arc = `a${radius} ${radius} 0 1 0`;
    return `M${left} ${top}${arc} ${width} 0${arc} -${width} 0z`;
  };
  let path = circle(cx, cy, r);
  for (let i = 0; i < 5; i++) {
    const angle = ((i * 72 - 90) * Math.PI) / 180;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    path += circle(cx + dx * r * 0.58, cy + dy * r * 0.58, r * 0.22);
  }
  return path;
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
  const player = post.querySelector(playerSelector);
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
  return (Date.now() - parseStamp(stamp)) / 3.6e6;
}

/**
 * Reads one of Reddit's timestamps.
 * @param {string} stamp eg "2026-12-11T22:37:22.540000+0000".
 * @return {number} The time in ms since 1970, or NaN if unreadable.
 */
function parseStamp(stamp) {
  // Trim to milliseconds and add the colon to the offset, for Date.parse
  const iso = stamp
    .replace(/(\.\d{3})\d*/, "$1")
    .replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
  return Date.parse(iso);
}

/**
 * Formats an age compactly, eg "45m", "18h", "3d", "4.3mon", "2.6yr".
 * Past 90 days it counts months (365/12 days each), and from 12 months
 * years, both to two significant figures.
 * @param {number} hours The age in hours.
 * @return {string} The age.
 */
function fmtAge(hours) {
  if (isNaN(hours)) return "?";
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + "m";
  if (hours < 48) return Math.round(hours) + "h";
  const days = hours / 24;
  if (days <= 90) return Math.round(days) + "d";
  // Rounded first, so eg 11.97 months shows as "1.0yr", not "12mon"
  const months = (days / (365 / 12)).toPrecision(2);
  if (Number(months) < 12) return months + "mon";
  return Math.max(days / 365, 1).toPrecision(2) + "yr";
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
 * Colors for an upvote ratio: light green at 100%, yellow at 75%, red at 50%
 * or less, blended in between.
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
 * A background color with black or white text, whichever has the higher
 * contrast ratio (WCAG relative luminance).
 * @param {string} hex The background color, "#rrggbb".
 * @return {!Object} Inline styles.
 */
function colorStyle(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    c /= 255;
    if (c <= 0.03928) return c / 12.92;
    return Math.pow((c + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Contrast with black is (lum + 0.05) / 0.05, with white 1.05 / (lum + 0.05);
  // they are equal at lum = 0.179
  return { backgroundColor: hex, color: lum > 0.179 ? "black" : "white" };
}

/**
 * The upvote ratio at a point on the Up% strip (100% at the left end).
 * @param {number} frac Fraction (0-1) along the strip.
 * @return {number} The ratio.
 */
function fracToRatio(frac) {
  return 1 - frac * (1 - upMin);
}

/**
 * Hides rows that fail a filter, and updates the count and reset button. On a
 * user's page, first merges copies of a post into one row; a filter then
 * judges the group by that row.
 */
function applyLedgerFilters() {
  if (ledgerPage.isUser) mergeCopies();
  const rows = ledgerPostRows();
  for (const row of rows) {
    const old = Number(row.dataset.ageFrac) > ledgerFilters.age;
    const low = Number(row.dataset.ratio) < ledgerFilters.up;
    row.classList.toggle("ldgHidden", old || low);
  }
  // Count what actually shows, so rows hidden by the user style count too
  const shownRows = shownLedgerRows();
  const shown = shownRows.length;
  updateBookmarkRows(shownRows);
  // Copies count as one post with the row that stands for them, and rows
  // already opened by "Open 25" are counted apart
  const single = rows.filter((row) => !row.classList.contains("ldgCopy"));
  const isOpened = (row) => row.classList.contains("ldgOpened");
  const opened = single.filter(isOpened).length;
  const total = single.length - opened;
  const note = document.getElementById("ldgNote");
  if (shown === total) {
    note.textContent = `${total} posts`;
  } else {
    note.textContent = `${shown} of ${total} posts`;
  }
  if (opened > 0) note.textContent += `, ${opened} opened`;
  updateOpenAll(shown);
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
  const rows = ledgerPostRows();
  rows.sort((a, b) => {
    const x = a.dataset[key];
    const y = b.dataset[key];
    if (isText) return ledgerSort.dir * x.localeCompare(y);
    return ledgerSort.dir * ((Number(x) || 0) - (Number(y) || 0));
  });
  ledger.rows.append(...rows);
  // Bookmark rows mark places in Reddit's order, so they mean nothing now
  ledger.root.classList.add("ldgSorted");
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
 * Works out how many whole title lines fit in a row.
 * @param {number} px The row height in pixels, with its 1px bottom border.
 * @return {number} The number of lines, at least 1.
 */
function titleLines(px) {
  return Math.max(1, Math.floor((px - 1) / titleLineHeight));
}

/**
 * Sets the row (and thumbnail) height and the number of lines a title may
 * use, and saves the height.
 * @param {number} px The height in pixels.
 */
function setRowHeight(px) {
  ledger.root.style.setProperty("--ldgRowH", px + "px");
  ledger.root.style.setProperty("--ldgTitleLines", titleLines(px));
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
    ${blockerStyles()}
    ${hidden} {
        display: none ! important;
    }

    #ldgRoot {
        --ldgRowH: 62px;
        --ldgTitleLines: 3;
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
    ${selectStyles()}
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
    ${openAllStyles()}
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
    /* ldgProbe: briefly off, to see what the user style hides */
    #ldgRoot:not(.ldgProbe) .ldgRow:is(.ldgHidden, .ldgOpened, .ldgCopy) {
        display: none ! important;
    }
    /* Bookmark rows: thin, across every column */
    .ldgMark {
        padding: 1px 6px; font-size: 11px; line-height: 14px;
        text-align: left; background: #f3f3f3; color: #666;
        border-bottom: 1px solid #ddd;
    }
    .ldgMark.ldgHidden, .ldgSorted .ldgMark { display: none; }
    .ldgCell {
        height: 100%; padding: 0 6px; overflow: hidden;
        display: flex; align-items: center;
        white-space: nowrap; text-overflow: ellipsis;
    }
    /* Columns left out (see updateLedgerColumns) */
    #ldgRoot.ldgNoUp .ldgColUp, #ldgRoot.ldgNoSub .ldgColSub,
    #ldgRoot.ldgNoAuth .ldgColAuth {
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
    /* As many whole lines as the row has room for (see setRowHeight) */
    .ldgTitleLink {
        display: -webkit-box; -webkit-box-orient: vertical;
        -webkit-line-clamp: var(--ldgTitleLines);
        min-width: 0; overflow: hidden;
        line-height: ${titleLineHeight}px;
        white-space: normal; overflow-wrap: anywhere;
    }
    /* Outside site: a small button ahead of the title; long names crop */
    .ldgExt {
        flex: none; max-width: 120px; overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap;
        font-size: 11px; line-height: 16px; padding: 0 6px;
        border: 1px solid #c8ccd2; border-radius: 3px;
        background: #f7f8fa; color: #444;
    }
    #ldgRoot .ldgExt:hover { text-decoration: none; border-color: #888; }
    /* Media icon and count (see mediaIcons) */
    #ldgRoot .ldgMedia {
        flex: none; display: inline-flex; align-items: center; gap: 2px;
        white-space: nowrap; font-size: 12px; font-weight: 600;
        line-height: 16px;
    }
    ${Object.keys(mediaIcons)
      .map(
        (kind) =>
          `#ldgRoot .ldgMedia-${kind} { color: ${mediaIcons[kind].color}; }`
      )
      .join("\n    ")}
    .ldgMedia svg { display: block; flex: none; }
    .ldgMedia .ldgIconImage { color: ${mediaIcons.image.color}; }
    .ldgMedia .ldgIconVideo { color: ${mediaIcons.video.color}; }
    .ldgMedia svg > * { fill: currentColor; }
    .ldgMedia svg > .ldgIconLine {
        fill: none; stroke: currentColor; stroke-width: 1.5;
    }
    .ldgTag {
        flex: none; white-space: nowrap;
        font-size: 10px; font-weight: bold; padding: 0 4px; line-height: 15px;
        border-radius: 3px; background: #444; color: white;
    }
    /* Number of copies of a post that the row stands for */
    .ldgCopies {
        flex: none; white-space: nowrap; cursor: help;
        font-size: 11px; font-weight: 600; line-height: 15px; padding: 0 4px;
        border: 1px solid #b9c3ee; border-radius: 3px;
        background: #e8ecff; color: #334;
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
        text-overflow: ellipsis; white-space: nowrap;
        font-size: 10px; line-height: 15px;
        padding: 0 5px; border: 1px solid #ccc; border-radius: 3px;
        color: #666;
    }
    ${ledgerPage.isUser ? silStyles() : ""}
    /* In a ledger row: in line with the title, not over a picture */
    .ldgSil { flex: none; }
    .silRoot:not(.silOn) .ldgSil { display: none; }
    .ldgSil .silPick {
        position: static; background: none; box-shadow: none;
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

/**
 * Cleans every link on the page once (see sanitizeLinks()). Comments loaded
 * later are cleaned as moveOneComment() relocates them.
 */
function basicHyperlinks() {
  logX("Scanning hyperlinks to remove click intercept");
  const cleaned = sanitizeLinks(document);
  logX(`  Sanitized ${cleaned} hyperlinks`);
}

/**
 * Cleans the links inside an element. Reddit intercepts clicks on links to
 * other sites, which adds nothing and can slow down reaching the other
 * site. Each such link is replaced with a copy without Reddit's attributes
 * (https://stackoverflow.com/a/4386514). Links to comment pages on Reddit
 * get sort=top unless they set a sort already.
 * @param {!ParentNode} root The element (or document) to search.
 * @return {number} How many outside links were replaced.
 */
function sanitizeLinks(root) {
  const myDomain = window.location.hostname;
  // A static list, so replacing links while looping is safe
  const allLinks = root.querySelectorAll("a[href]");
  let cleaned = 0;
  for (const lnk of allLinks) {
    // Ignore any links that are to Reddit itself
    if (lnk.hostname === myDomain) {
      // If the link is to a comments page, sort by top unless a sort is set.
      // URL keeps the parameter ahead of any #fragment.
      if (isPostPath(lnk.pathname)) {
        const url = new URL(lnk.href);
        if (!url.searchParams.has("sort")) {
          url.searchParams.set("sort", "top");
          lnk.href = url.href;
        }
      }
      continue;
    }
    // Already cleaned (by an earlier pass)
    if (lnk.dataset.pmClean) continue;
    // Replace the link with a copy, which drops Reddit's click handlers
    const cloneLink = lnk.cloneNode(true);
    // Cloning did not seem to sanitize as expected.
    // But removing some Reddit attributes did?
    // The first ATTR is the key one, but clearing the others to tidy up
    cloneLink.removeAttribute("data-outbound-url");
    cloneLink.removeAttribute("data-outbound-expiration");
    cloneLink.removeAttribute("data-href-url");
    cloneLink.dataset.pmClean = "1";
    lnk.replaceWith(cloneLink);
    cleaned++;
  }
  return cleaned;
}

/**
 * Styles for the "Open all" buttons and their (?) note, shared by the
 * ledger and the post page's gallery.
 * @return {string} The CSS.
 */
function openAllStyles() {
  return `
    .ldgGroup { display: inline-flex; align-items: center; gap: 4px; }
    /* Content green, Comments blue: pale fills like the reset button,
       with a stronger border and text so the two are told apart */
    .ldgOpen {
        font: inherit; font-size: 11px; font-weight: 600; padding: 0 6px;
        cursor: pointer; border: 1px solid; border-radius: 3px;
    }
    .ldgOpen[data-kind="content"] {
        background: #dcf3e2; border-color: #5aa872; color: #1d5e30;
    }
    .ldgOpen[data-kind="content"]:hover { background: #bfe8ca; }
    .ldgOpen[data-kind="comments"] {
        background: #dfe9ff; border-color: #6f93d8; color: #1a4fb5;
    }
    .ldgOpen[data-kind="comments"]:hover { background: #c6d8ff; }
    .ldgOpen:disabled { cursor: default; opacity: 0.5; }
    /* (?) after the "Open all" buttons, and its note */
    .ldgHelpWrap { position: relative; display: inline-flex; }
    .ldgHelp {
        display: inline-flex; align-items: center; justify-content: center;
        width: 15px; height: 15px; border-radius: 50%;
        background: #808080; color: white; font-size: 11px;
        font-weight: bold; cursor: pointer; user-select: none;
    }
    .ldgHelpBox {
        display: none; position: absolute; top: 100%; left: 0;
        z-index: 10; width: 392px; max-width: calc(100vw - 16px);
        box-sizing: border-box; margin-top: 4px; padding: 8px 22px 8px 10px;
        background: white; color: #1a1a1a; border: 1px solid #999;
        border-radius: 4px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        font-size: 12px; font-style: normal; font-weight: normal;
        line-height: 1.4; white-space: normal;
    }
    .ldgHelpWrap:hover .ldgHelpBox, .ldgHelpWrap.ldgPinned .ldgHelpBox {
        display: block;
    }
    .ldgHelpWrap.ldgShut:not(.ldgPinned) .ldgHelpBox { display: none; }
    .ldgHelpBox p { margin: 6px 0 0; }
    .ldgHelpBox ul { margin: 4px 0 0; padding-left: 18px; }
    .ldgHelpBox code {
        font-size: 11px; background: #f0f0f0; padding: 0 3px;
        border-radius: 2px;
    }
    /* The close button only shows once the note is kept open */
    .ldgHelpX {
        display: none; position: absolute; top: 2px; right: 6px;
        font-size: 15px; color: #666; cursor: pointer;
    }
    .ldgHelpWrap.ldgPinned .ldgHelpX { display: block; }
    .ldgHelpX:hover { color: black; }
  `;
}

/**
 * Styles for the chips built by makeChip().
 * @return {string} The CSS.
 */
function chipStyles() {
  return `
    .pmChip {
        display: inline-block; padding: 0 5px; border-radius: 3px;
        font-size: 12px; font-weight: 600; line-height: 18px;
        white-space: nowrap; font-variant-numeric: tabular-nums;
    }
    .pmChip.pmSmall {
        font-size: 10px; font-weight: 400; line-height: 14px; padding: 0 3px;
    }
  `;
}

/**
 * Styles for the sort and time range drop-downs.
 * @return {string} The CSS.
 */
function selectStyles() {
  return `
    .ldgSelect {
        font: inherit; font-size: 12px; padding: 0 2px; height: 20px;
        border: 1px solid #999; border-radius: 3px;
        background: white; color: black; cursor: pointer;
    }
  `;
}

/**
 * CSS against Reddit's blocking dialogs (eg the "Mature Content" banner),
 * shared by the post page and the ledger. Reddit's own head style sets
 * .rpl-scroll-lock { overflow: hidden !important } on body while one is
 * open, which stops all scrolling; the html prefix outranks that rule
 * wherever ours sits in the page.
 * @return {string} The rules.
 */
function blockerStyles() {
  return `
    configured-xpromo-modal, .configured-xpromo-modal {
        display: none !important;
    }
    html body.rpl-scroll-lock {
        overflow: visible !important; padding-right: 0 !important;
    }
  `;
}

/**
 * Styles for the Simple Image Library toggle, icons and toast.
 * @return {string} The CSS.
 */
function silStyles() {
  return `
    /* Reddit styles every button: start from nothing */
    .silIcon { all: unset; }
    /* No taller than the slider, so the media bar keeps its height */
    .silIcon {
        display: block; flex: none; width: 16px; height: 16px;
        cursor: pointer; color: #808080;
    }
    .silIcon:focus-visible { outline: 2px solid #1a4fb5; }
    .silIcon svg { display: block; width: 100%; height: 100%; }
    .silLogo { fill: none; stroke: currentColor; stroke-width: 2.5; }
    .silCheck circle { fill: #1f9d3a; }
    .silCheck path { fill: none; stroke: white; stroke-width: 3; }
    .silOn .silToggle, .silPick { color: #f07800; }
    /* The box around an image, with its icon in the corner. The pale
       backing keeps the icon visible on any image. */
    .silBox { position: relative; }
    .silFit { width: fit-content; max-width: 100%; }
    .silPick {
        position: absolute; top: 4px; right: 4px; z-index: 1;
        background: rgba(255, 255, 255, 0.9); border-radius: 3px;
        box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.9);
    }
    .silPick[aria-pressed="true"] { border-radius: 50%; }
    .silPick[aria-busy] { cursor: progress; opacity: 0.5; }
    .silRoot:not(.silOn) .silPick { display: none; }
    #silToast {
        position: absolute; z-index: 10; padding: 3px 8px;
        background: #333; color: white; border-radius: 4px;
        font-size: 12px; white-space: nowrap; pointer-events: none;
    }
  `;
}

/** Adds the post page's styles. */
function setStyles() {
  const style = document.createElement("style");

  style.textContent = `
    ${blockerStyles()}
    #newSpace {
        max-width: 1100px; margin: 0 auto; padding: 0 12px 40px;
        position: relative; z-index: 3;
        background: white; color: #1a1a1a;
        font: 14px/1.4 system-ui, sans-serif;
    }
    #newSpace a { color: #1a4fb5; text-decoration: none; }
    #newSpace a:hover { text-decoration: underline; }

    /* Small pieces: chips (numbers), tags (flair), buttons */
    ${chipStyles()}
    .pmTag {
        display: inline-block; font-size: 10px; font-weight: 700;
        padding: 0 5px; border-radius: 3px; line-height: 16px;
        background: #e8e8e8; color: #444; white-space: nowrap;
    }
    .pmTag.pmDark { background: #444; color: white; }
    .pmTag.pmOp { background: cyan; color: black; }
    .pmGone { color: #999 ! important; font-style: italic; }
    #newSpace .pmExt {
        display: inline-block; max-width: 160px; overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap;
        border: 1px solid #bbb; border-radius: 3px; padding: 0 6px;
        font-size: 11px; line-height: 17px; color: #333; background: #f7f7f7;
    }
    #newSpace .pmExt:hover { text-decoration: none; border-color: #777; }
    .pmGrow { flex: 1; }

    /* Header */
    #pmHead { padding: 10px 0 6px; }
    .pmLine1 {
        display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
        font-size: 12px;
    }
    #newSpace .pmSub { font-weight: 600; color: #2a7a46; }
    #newSpace .pmAuth { color: #666; }
    #newSpace .pmTitle {
        font-size: 21px; line-height: 1.25; margin: 6px 0 2px;
        font-weight: 650; color: #1a1a1a;
    }
    .pmDetails { font-size: 11px; color: #888; }
    .pmDetails b { color: #555; font-weight: 600; }

    /* Content, and the media size slider */
    .pmMediaBar {
        display: flex; gap: 10px; align-items: center;
        font-size: 11px; color: #777; margin: 4px 0;
    }
    #contentDiv { margin: 6px 0 12px; }
    .pmMedia {
        display: block; max-width: 100%; max-height: var(--pmMediaH);
        width: auto; height: auto; object-fit: contain;
    }
    .vidDiv video {
        display: block; max-width: 100%; max-height: var(--pmMediaH);
        width: auto; height: auto; object-fit: contain; background: black;
    }
    ${openAllStyles()}
    /* Reddit's page styles make buttons tall: keep it a line high */
    .pmMediaBar .ldgOpen {
        height: 20px; min-height: 0; line-height: 18px;
    }
    ${silStyles()}
    #newGallery { display: flex; flex-wrap: wrap; gap: 6px; }
    .tilesz { width: var(--pmTile); height: var(--pmTile); }
    .tile {
        display: flex; align-items: center; justify-content: center;
        overflow: hidden; background: #eee;
    }
    .tile img {
        max-width: 100%; max-height: 100%; object-fit: contain;
        display: block; margin-bottom: unset ! important;
    }
    .contentNote {
        color: #8a6d3b; font-style: italic; font-size: 12px;
        padding: 4px 8px; margin: 4px 0;
        border: 1px dashed tan; width: max-content; max-width: 100%;
    }
    /* Right-triangle slider: a wedge, thin on the left */
    .pmWedge {
        -moz-appearance: none; -webkit-appearance: none; appearance: none;
        width: 90px; height: 16px; margin: 0; cursor: ew-resize;
        background: linear-gradient(to top left, #9aa0a8 50%, transparent 50%);
    }
    .pmWedge::-moz-range-track { background: transparent; }
    .pmWedge::-moz-range-thumb {
        width: 4px; height: 18px; border: 1px solid #333; border-radius: 1px;
        background: white;
    }
    .pmWedge::-webkit-slider-thumb {
        -webkit-appearance: none; width: 6px; height: 18px;
        border: 1px solid #333; border-radius: 1px; background: white;
    }

    /* Comment bar */
    #pmComBar {
        position: sticky; top: 0; z-index: 5;
        display: flex; align-items: center; gap: 12px; white-space: nowrap;
        padding: 4px 8px; margin-bottom: 6px; font-size: 12px;
        background: #fafafa; border: 1px solid #e2e2e2; border-radius: 4px;
    }
    .pmGroup { display: inline-flex; align-items: center; gap: 3px; }
    #pmHisto {
        display: inline-flex; align-items: flex-end; gap: 1px; height: 22px;
        padding: 0 2px; border-bottom: 1px solid #bbb; cursor: crosshair;
    }
    #pmHisto span {
        width: 5px; min-height: 2px; border-radius: 1px 1px 0 0;
        outline: 1px solid rgba(0, 0, 0, 0.12); outline-offset: -1px;
    }
    #pmHisto span.pmOut { opacity: 0.25; }
    .pmAll { font-size: 11px; color: #555; cursor: pointer; }
    .pmAll:hover { text-decoration: underline; }
    .pmSeg {
        display: inline-flex; border: 1px solid #bbb; border-radius: 3px;
        overflow: hidden;
    }
    /* Reddit styles every button: start from nothing */
    .pmSeg button, .pmBtn { all: unset; }
    .pmSeg button, .pmBtn {
        font: inherit; font-size: 12px; line-height: 18px; padding: 0 7px;
        border: 0; border-right: 1px solid #ddd; background: white;
        color: #1a1a1a; cursor: pointer;
    }
    .pmSeg button:last-child { border-right: 0; }
    .pmSeg button.pmOn { background: #333; color: white; }
    /* The same with links */
    #newSpace .pmSeg a {
        font-size: 12px; line-height: 18px; padding: 0 7px;
        background: white; color: #1a1a1a;
    }
    .pmSeg a + a { border-left: 1px solid #ddd; }
    #newSpace .pmSeg a:hover { background: #e0e6ff; text-decoration: none; }
    #newSpace .pmSeg a[aria-current] { background: #333; color: white; }
    .pmBtn { border: 1px solid #bbb; border-radius: 3px; }
    .pmNote { color: #888; }
    .pmPin {
        flex: 1 1 0; min-width: 0; text-align: right; color: #555;
        font-size: 11px; overflow: hidden; text-overflow: ellipsis;
    }

    /* Comments: replies hang from a rail in their parent's depth color.
       Lists are flex columns so sorting can use "order" (see
       sortComments) */
    #commentDiv, .cmtKids { display: flex; flex-direction: column; }
    #commentDiv > .cmt {
        border-top: 1px solid #eee; padding-top: 5px; margin-top: 5px;
    }
    .cmtKids {
        margin-left: 9px; padding-left: 10px;
        border-left: 2px solid var(--rail); cursor: pointer;
    }
    .cmtKids > * { cursor: auto; }
    .cmtKids:empty { display: none; }
    .cmtHead {
        display: flex; align-items: center; gap: 6px;
        font-size: 12px; line-height: 20px;
    }
    .cmtTog {
        width: 14px; color: #999; cursor: pointer; text-align: center;
        font-size: 10px; user-select: none;
    }
    .cmtTog:hover { color: black; }
    #newSpace .cmtAuth { font-weight: 600; color: #444; }
    .cmtHidden { color: #999; font-size: 11px; }
    .cmtText { margin: 1px 0 4px 20px; max-width: 820px; }
    .cmtText p { margin: 0 0 0.45em; }
    .cmtVid {
        display: block; max-width: 100%; max-height: 400px;
        margin: 4px 0; background: black;
    }
    .cmtVidCap { font-size: 12px; color: #666; margin-bottom: 4px; }
    .cmtText p:last-child { margin-bottom: 0; }
    .cmtText blockquote {
        margin: 0.3em 0; padding-left: 8px; border-left: 3px solid #ccc;
        color: #555;
    }
    .cmtClosed > .cmtBody .cmtText, .cmtClosed > .cmtKids { display: none; }
    .cmtClosed > .cmtBody .cmtHead { opacity: 0.7; }
    .cmtOut { display: none ! important; }
    .cmtDim > .cmtBody { opacity: 0.45; }
    .cmtBare > .cmtBody { display: none; }

    /* "N more replies": small, plain text, no icon, after the replies */
    .moreReplies { order: 99999; }
    .moreReplies, .moreReplies button {
       font-size: 11px ! important;
       color: gray ! important;
       min-height: unset ! important;
       padding: 0 ! important;
       cursor: pointer;
    }
    .moreReplies button:hover { text-decoration: underline; }
    .moreReplies svg { display: none ! important; }
   `;
  document.head.appendChild(style);
}
