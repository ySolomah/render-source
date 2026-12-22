import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createReadStream, readFileSync } from "node:fs";
import { mkdir, readdir, rm, stat, statfs } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { videoId } from "../public/app.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const folder = process.env.LESSON_JOB_DIR || join(root, ".runtime", "jobs");
const yt = process.env.LESSON_YT_DLP || join(root, ".runtime", "python", "bin", "yt-dlp");
const jobs = new Map();
const hour = 3600 * 1000;
const lifetime = Number(process.env.LESSON_RETENTION_HOURS || 12) * hour;
const concurrent = Number(process.env.LESSON_CONCURRENT_JOBS || 2);
const minimumFreeBytes = Number(process.env.LESSON_MIN_FREE_GIB || 28) * 1024 ** 3;
const inputLimit = process.env.LESSON_INPUT_LIMIT || "12G";
const maxDuration = 5 * 3600;
const assets = new Map([
  ["/", ["./index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["./app.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["../public/style.css", "text/css; charset=utf-8"]],
].map(([path, [file, type]]) => [path, [readFileSync(new URL(file, import.meta.url)), type]]));
await mkdir(folder, { recursive: true, mode: 0o700 });
for (const file of await readdir(folder)) {
  if (/^[A-Za-z0-9_-]{11}\.(mp3|mp4)$/.test(file)) await rm(join(folder, file), {
    recursive: true, force: true,
  });
}

async function convert(key, job, id, format) {
  const work = join(folder, key);
  try {
    await mkdir(work, { mode: 0o700 });
    const url = "https://www.youtube.com/watch?v=" + id;
    const options = {
      timeout: 3 * hour, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
    };
    const base = [
      "--ignore-config", "--no-playlist", "--no-progress", "--no-colors",
      "--socket-timeout", "25", "--js-runtimes", "node:" + process.execPath,
    ];
    const { stdout } = await run(yt, [...base, "--skip-download", "--dump-single-json", "--", url], {
      ...options, timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    const info = JSON.parse(stdout);
    if (!Number.isFinite(info.duration) || info.duration <= 0 ||
        info.duration > maxDuration || info.is_live || info.live_status === "is_upcoming") {
      throw new Error("Choose a recorded video that is five hours or shorter.");
    }
    job.state = "processing";
    const mediaArgs = format === "mp3"
      ? ["-f", "bestaudio/best", "--extract-audio", "--audio-format", "mp3", "--audio-quality", "320K"]
      : ["-f", "bv*+ba/b", "--merge-output-format", "mp4", "--remux-video", "mp4"];
    await run(yt, [
      ...base, "--match-filter", "duration <= 18000 & !is_live", "--max-filesize", inputLimit,
      "--abort-on-unavailable-fragment", ...mediaArgs, "-o", join(work, "lesson.%(ext)s"), "--", url,
    ], options);
    const target = join(work, "lesson." + format);
    const inspected = await run("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,codec_name,bit_rate",
      "-of", "json", target,
    ], { timeout: 30000 });
    const streams = JSON.parse(inspected.stdout).streams;
    const audio = streams.find(stream => stream.codec_type === "audio");
    if (format === "mp3" && (audio?.codec_name !== "mp3" || Number(audio.bit_rate) !== 320000)) {
      throw new Error("The 320 kbps encode failed verification.");
    }
    if (format === "mp4" && (!audio || !streams.some(stream => stream.codec_type === "video"))) {
      throw new Error("The output is missing video or audio.");
    }
    job.state = "ready";
  } catch (error) {
    const stage = job.state === "checking" ? "source lookup" : "media conversion";
    const diagnostic = String(error.stderr || "");
    let message = diagnostic
      ? "The " + stage + " failed. Check the Render logs for the error category."
      : error.message;
    if (/sign in|confirm you.re not a bot|login required/i.test(diagnostic)) {
      message = "YouTube requires sign-in for this request from the host.";
    } else if (/HTTP Error (403|429)|Too Many Requests|Forbidden/i.test(diagnostic)) {
      message = "YouTube or its media server blocked or rate-limited this host.";
    } else if (/video unavailable|private video|video has been removed/i.test(diagnostic)) {
      message = "YouTube reported that this video is unavailable to the host.";
    } else if (/no space left|disk quota exceeded/i.test(diagnostic)) {
      message = "The host ran out of temporary storage.";
    } else if (/requested format is not available/i.test(diagnostic)) {
      message = "YouTube did not provide a compatible format to this host.";
    } else if (/ffmpeg|ffprobe/i.test(diagnostic)) {
      message = "FFmpeg could not finish processing this video.";
    }
    console.error("Conversion failed:", stage, format, message, "exit:", error.code ?? "unknown");
    await rm(work, { recursive: true, force: true }).catch(() => {});
    job.message = message;
    job.state = "failed";
  } finally {
    job.finished = Date.now();
  }
}
setInterval(async () => {
  for (const [id, job] of jobs) {
    if (!job.finished || Date.now() - job.finished < lifetime || job.readers) continue;
    jobs.delete(id);
    await rm(join(folder, id), { recursive: true, force: true }).catch(() => {});
  }
}, 60 * 1000).unref();

function json(response, code, body) {
  response.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function download(request, response, key, job) {
  const format = key.slice(-3);
  const path = join(folder, key, "lesson." + format);
  job.readers++;
  try {
    const { size } = await stat(path);
    let start = 0;
    let end = size - 1;
    const range = request.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      } else if (match?.[2]) {
        start = Math.max(0, size - Number(match[2]));
      } else {
        start = size;
      }
      if (!(start <= end && end < size)) {
        response.writeHead(416, { "Content-Range": "bytes */" + size }).end();
        return;
      }
    }
    const headers = {
      "Content-Type": format === "mp3" ? "audio/mpeg" : "video/mp4",
      "Content-Length": end - start + 1,
      "Content-Disposition": 'attachment; filename="' + key + '"',
      "Accept-Ranges": "bytes",
    };
    if (range) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
    response.writeHead(range ? 206 : 200, headers);
    if (request.method === "HEAD") return response.end();
    await pipeline(createReadStream(path, { start, end }), response);
  } finally {
    job.readers--;
  }
}

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; form-action 'self'");
  try {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    if (request.method === "GET" && assets.has(path)) {
      const [body, type] = assets.get(path);
      response.writeHead(200, { "Content-Type": type });
      return response.end(body);
    }
    if (request.method === "POST" && path === "/jobs") {
      if (request.headers["content-type"] !== "application/json") {
        return json(response, 415, { error: "Expected a conversion request." });
      }
      const parts = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 4096) return json(response, 413, { error: "Request too large." });
        parts.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(parts)); } catch {
        return json(response, 400, { error: "Invalid request." });
      }
      const id = typeof input?.url === "string" ? videoId(input.url) : null;
      const format = input?.format;
      if (!id || !["mp3", "mp4"].includes(format) || input.authorized !== true) {
        return json(response, 400, { error: "Enter a YouTube video link and confirm permission." });
      }
      const key = id + "." + format;
      let job = jobs.get(key);
      if (job && job.state !== "failed") return json(response, 200, { key });
      if ([...jobs.values()].filter(item => !item.finished).length >= concurrent || jobs.size >= 60) {
        return json(response, 429, { error: "The converter is busy. Try again shortly." });
      }
      const disk = await statfs(folder);
      if (disk.bavail * disk.bsize < minimumFreeBytes) {
        return json(response, 503, { error: "The converter is low on storage. Try again later." });
      }
      // Recheck the queue after the asynchronous disk check before starting a job.
      job = jobs.get(key);
      if (job && job.state !== "failed") return json(response, 200, { key });
      if ([...jobs.values()].filter(item => !item.finished).length >= concurrent || jobs.size >= 60) {
        return json(response, 429, { error: "The converter is busy. Try again shortly." });
      }
      job = { state: "checking", readers: 0 };
      jobs.set(key, job);
      void convert(key, job, id, format);
      return json(response, 202, { key });
    }
    const match = /^\/(jobs|files)\/([A-Za-z0-9_-]{11}\.(?:mp3|mp4))$/.exec(path);
    const job = match && jobs.get(match[2]);
    if (job && match[1] === "jobs" && request.method === "GET") {
      return json(response, 200, { state: job.state, message: job.message });
    }
    if (job?.state === "ready" && match[1] === "files" && ["GET", "HEAD"].includes(request.method)) {
      return await download(request, response, match[2], job);
    }
    json(response, 404, { error: "Download unavailable or expired." });
  } catch {
    if (!response.headersSent) json(response, 500, { error: "The converter encountered an error." });
    else response.destroy();
  }
});
server.listen(
  Number(process.env.PORT || process.env.LESSON_PORT || 18763),
  process.env.LESSON_HOST || "127.0.0.1",
  () => {
    console.log("Class converter listening on", server.address().port);
  },
);
