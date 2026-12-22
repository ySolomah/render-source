import { lessons } from "./catalog.mjs";

export function videoId(value) {
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (!["https:", "http:"].includes(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  const [, route, pathId] = url.pathname.split("/");
  let id;
  if (host === "youtu.be") id = route;
  if (["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(host)) {
    if (route === "watch") id = url.searchParams.get("v");
    if (["shorts", "live", "embed"].includes(route)) id = pathId;
  }
  return /^[A-Za-z0-9_-]{11}$/.test(id ?? "") ? id : null;
}

if (typeof document !== "undefined") {
  const library = document.querySelector("#library");
  const status = document.querySelector("#status");
  const rows = new Map();
  function link(label, href) {
    const a = document.createElement("a");
    a.textContent = label;
    a.href = href;
    return a;
  }
  for (const lesson of lessons) {
    const article = document.createElement("article");
    article.tabIndex = -1;
    const title = document.createElement("h3");
    title.textContent = lesson.title;
    article.append(title);
    if (lesson.publisher) {
      const publisher = document.createElement("p");
      publisher.textContent = lesson.publisher;
      article.append(publisher);
    }
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(link("Watch on YouTube", `https://www.youtube.com/watch?v=${lesson.id}`));
    if (lesson.sourceUrl?.startsWith("https://")) actions.append(link("Publisher resource", lesson.sourceUrl));
    for (const format of lesson.formats ?? []) {
      const hosted = lesson.downloadUrls?.[format];
      const href = hosted?.startsWith("https://") ? hosted : `/downloads/${lesson.id}.${format}`;
      const download = link(format === "mp4" ? "Download MP4" : "Download MP3", href);
      if (href.startsWith("/")) download.download = `${lesson.id}.${format}`;
      actions.append(download);
    }
    article.append(actions);
    library.append(article);
    rows.set(lesson.id, article);
  }
  if (!lessons.length) library.textContent = "No lessons have been published yet.";
  document.querySelector("#lookup").addEventListener("submit", event => {
    event.preventDefault();
    const id = videoId(document.querySelector("#url").value);
    status.replaceChildren();
    if (!id) {
      status.textContent = "Enter a valid YouTube video link.";
      return;
    }
    const row = rows.get(id);
    if (row) {
      row.focus();
      row.scrollIntoView({ block: "nearest" });
      status.textContent = "Found in the library.";
    } else {
      status.append("This video is outside the class library. ", link("Watch on YouTube", `https://www.youtube.com/watch?v=${id}`));
    }
  });
}
