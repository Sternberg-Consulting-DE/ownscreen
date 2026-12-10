import { createReadStream } from "node:fs";
import { readFile, readdir, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Document, Packer, Paragraph, TextRun } from "docx";
import {
  GB,
  HttpError,
  atomicJSON,
  exists,
  id,
  numberEnv,
  readJSON,
  run,
  serveFile,
  textName,
  type,
} from "./media-http.mjs";

export const editingMethods = {
  async createEdit(m, data) {
    const jobs = await Promise.all(
      (await readdir(this.jobDir)).map((f) => readJSON(join(this.jobDir, f))),
    );
    if (
      jobs.filter(
        (j) =>
          j?.ownerEmail === m.ownerEmail &&
          ["queued", "processing"].includes(j.status),
      ).length >= 2
    )
      throw new HttpError(429, "Two edits are already in progress");
    if (m.mediaType === "image") throw new HttpError(400, "Choose a video");
    const info = await this.inspectOriginal(m);
    const start = Number(data.start ?? 0),
      end = Number(data.end ?? info.duration);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end > info.duration + 0.1 ||
      end <= start
    )
      throw new HttpError(400, "Invalid trim times");
    const cuts = (data.cuts || [])
      .map((c) => ({ start: Number(c.start), end: Number(c.end) }))
      .sort((a, b) => a.start - b.start);
    if (
      cuts.length > 30 ||
      cuts.some(
        (c) =>
          !Number.isFinite(c.start) ||
          !Number.isFinite(c.end) ||
          c.start < start ||
          c.end > end ||
          c.end <= c.start,
      )
    )
      throw new HttpError(400, "Invalid removed sections");
    const redactions = (data.redactions || []).map((r) =>
      Object.fromEntries(
        ["x", "y", "width", "height", "start", "end"].map((k) => [
          k,
          Number(r[k]),
        ]),
      ),
    );
    if (
      redactions.length > 30 ||
      redactions.some(
        (r) =>
          Object.values(r).some((x) => !Number.isFinite(x)) ||
          r.x < 0 ||
          r.y < 0 ||
          r.width <= 0 ||
          r.height <= 0 ||
          r.x + r.width > 1.001 ||
          r.y + r.height > 1.001 ||
          r.start < 0 ||
          r.end > info.duration + 0.1 ||
          r.end <= r.start,
      )
    )
      throw new HttpError(400, "Invalid redaction");
    let cursor = start;
    const intervals = [];
    for (const c of cuts) {
      if (c.start > cursor) intervals.push([cursor, c.start]);
      cursor = Math.max(cursor, c.end);
    }
    if (cursor < end) intervals.push([cursor, end]);
    if (!intervals.length)
      throw new HttpError(400, "Keep at least one section");
    await this.ensureCapacity(
      m.ownerEmail,
      Math.min(this.maxBytes, Math.max(m.bytes, 1048576)),
    );
    const j = {
      id: id(),
      type: "edit",
      ownerEmail: m.ownerEmail,
      filename: m.filename,
      status: "queued",
      intervals,
      redactions,
      createdAt: new Date().toISOString(),
    };
    this.retain(m.filename);
    await atomicJSON(join(this.jobDir, j.id + ".json"), j);
    this.queue(() => this.processEdit(j));
    return j;
  },
  async processEdit(j) {
    const output = join(this.root, `upload-${j.id}.part`);

    try {
      j.status = "processing";
      await atomicJSON(join(this.jobDir, j.id + ".json"), j);
      const m = await this.readMeta(j.filename);
      if (!m) throw new Error("Original recording unavailable");
      const path = await this.localFile(m);
      const info = JSON.parse(
        await run("ffprobe", [
          "-v",
          "error",
          "-show_streams",
          "-of",
          "json",
          path,
        ]),
      );
      const audio = info.streams.some((s) => s.codec_type === "audio");
      const filters = [];
      let video = "0:v";
      if (j.redactions.length) {
        filters.push(
          `[0:v]${j.redactions.map((r) => `drawbox=x=iw*${r.x}:y=ih*${r.y}:w=iw*${r.width}:h=ih*${r.height}:color=black:t=fill:enable='between(t,${r.start},${r.end})'`).join(",")}[masked]`,
        );
        video = "masked";
      }
      const sections = j.intervals.length;
      if (sections > 1) {
        filters.push(
          `[${video}]split=${sections}${j.intervals.map((_, i) => `[sourcev${i}]`).join("")}`,
        );
        if (audio)
          filters.push(
            `[0:a]asplit=${sections}${j.intervals.map((_, i) => `[sourcea${i}]`).join("")}`,
          );
      }
      j.intervals.forEach(([start, end], i) => {
        filters.push(
          `[${sections > 1 ? `sourcev${i}` : video}]trim=start=${start}:end=${end},setpts=PTS-STARTPTS[v${i}]`,
        );
        if (audio)
          filters.push(
            `[${sections > 1 ? `sourcea${i}` : "0:a"}]atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS[a${i}]`,
          );
      });
      filters.push(
        j.intervals.map((_, i) => `[v${i}]${audio ? `[a${i}]` : ""}`).join("") +
          `concat=n=${j.intervals.length}:v=1:a=${audio ? 1 : 0}[outv]${audio ? "[outa]" : ""}`,
      );
      const disk = await statfs(this.root);
      const used = (await this.all())
        .filter((r) => r.ownerEmail === m.ownerEmail)
        .reduce((n, r) => n + Number(r.bytes || 0), 0);
      const maxOutput = Math.floor(
        Math.min(
          this.maxBytes,
          this.quota - used,
          Number(disk.bavail) * Number(disk.bsize) -
            this.reserve -
            this.diskReserved,
        ),
      );
      if (maxOutput < 1)
        throw new HttpError(507, "No space available for edited version");
      const args = [
        "-v",
        "error",
        "-y",
        "-threads",
        "2",
        "-i",
        path,
        "-filter_complex_threads",
        "1",
        "-filter_complex",
        filters.join(";"),
        "-map",
        "[outv]",
        ...(audio ? ["-map", "[outa]"] : []),
        "-c:v",
        m.extension === "mp4" ? "libx264" : "libvpx-vp9",
        "-threads",
        "2",
        ...(m.extension === "webm"
          ? ["-deadline", "realtime", "-cpu-used", "4"]
          : ["-preset", "fast"]),
        "-crf",
        m.extension === "mp4" ? "23" : "32",
        ...(audio ? ["-c:a", m.extension === "mp4" ? "aac" : "libopus"] : []),
        ...(m.extension === "mp4" ? ["-movflags", "+faststart"] : []),
        "-fs",
        String(maxOutput),
        "-f",
        m.extension === "mp4" ? "mp4" : "webm",
        output,
      ];
      await run("ffmpeg", args, 3600000);
      const details = await this.validate(output, m.extension);
      const expectedDuration = j.intervals.reduce(
        (n, [start, end]) => n + end - start,
        0,
      );
      if (
        details.duration < expectedDuration - 0.2 ||
        (await stat(output)).size >= maxOutput
      )
        throw new HttpError(413, "Edited version exceeds storage limits");
      const size = (await stat(output)).size;
      await this.ensureCapacity(m.ownerEmail, size);
      const edited = await this.finalize(
        output,
        {
          name: m.displayName + " (edited)",
          extension: m.extension,
          ownerEmail: m.ownerEmail,
        },
        { originalFilename: m.filename },
      );
      j.recording = this.publicMeta(edited);
      j.status = "ready";
    } catch (e) {
      j.status = "failed";
      j.error = e.status
        ? e.message
        : "Editing failed. The original is preserved.";
      console.error("Edit job:", e.message);
    } finally {
      await rm(output, { force: true });
      this.release(j.filename);
      await atomicJSON(join(this.jobDir, j.id + ".json"), j);
    }
  },
  async transcribe(m, regenerate) {
    if (this.transcriptions.has(m.filename))
      return this.transcriptions.get(m.filename);
    if (
      !regenerate &&
      m.transcript?.status === "ready" &&
      (await exists(join(this.meta, m.filename + ".transcript.json")))
    )
      return;
    const key = process.env.DEEPGRAM_API_KEY || process.env.DEEPGRAMM_API_KEY;
    if (!key) throw new HttpError(503, "Transcription is not configured");
    this.retain(m.filename);
    const task = (async () => {
      await this.lock(m.filename, async () => {
        m = await this.readMeta(m.filename);
        m.transcript = { ...m.transcript, status: "queued" };
        await this.saveMeta(m);
      });
      return this.queue(async () => {
        try {
          await this.lock(m.filename, async () => {
            m = await this.readMeta(m.filename);
            m.transcript = { ...m.transcript, status: "processing" };
            await this.saveMeta(m);
          });
          const path = await this.localFile(m);
          const url = new URL(
            (process.env.DEEPGRAM_API_BASE_URL || "https://api.deepgram.com") +
              "/v1/listen",
          );
          const model = process.env.DEEPGRAM_MODEL || "nova-3";
          const configuredLanguage = (process.env.DEEPGRAM_LANGUAGE || process.env.TRANSCRIPTION_LANGUAGE || "").trim();
          const language = configuredLanguage && configuredLanguage !== "auto" ? configuredLanguage : "";
          const multilingual = !language && ["nova-3", "nova-3-general"].includes(model);
          url.searchParams.set("model", model);
          url.searchParams.set("smart_format", "true");
          url.searchParams.set("punctuate", "true");
          if (language) url.searchParams.set("language", language);
          else if (multilingual) url.searchParams.set("language", "multi");
          else url.searchParams.set("detect_language", "true");
          const stream = createReadStream(path);
          let r;
          try {
            r = await fetch(url, {
              method: "POST",
              headers: {
                Authorization: `Token ${key}`,
                "Content-Type": type(m.filename),
              },
              body: stream,
              duplex: "half",
              signal: AbortSignal.timeout(
                numberEnv("DEEPGRAM_TIMEOUT_MS", 600000),
              ),
            });
          } finally {
            stream.destroy();
          }
          if (!r.ok) throw new Error("Transcription provider request failed");
          const data = await r.json();
          const alt = data.results?.channels?.[0]?.alternatives?.[0];
          if (!alt || typeof alt.transcript !== "string")
            throw new Error("Invalid provider response");
          const words = alt.words || [];
          const segments = [];
          for (let i = 0; i < words.length; i += 10) {
            const group = words.slice(i, i + 10);
            if (
              group.every(
                (w) => Number.isFinite(w.start) && Number.isFinite(w.end),
              )
            )
              segments.push({
                start: group[0].start,
                end: group.at(-1).end,
                text: group.map((w) => w.punctuated_word || w.word).join(" "),
              });
          }
          const detectedLanguages = (Array.isArray(alt.languages) ? alt.languages : [data.results?.channels?.[0]?.detected_language || alt.detected_language])
            .filter(value => typeof value === "string" && /^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$/.test(value)).slice(0, 60);
          const transcript = {
            version: 2,
            text: alt.transcript,
            segments,
            language: language || (detectedLanguages.length === 1 ? detectedLanguages[0] : multilingual ? "multi" : "auto"),
            languages: detectedLanguages,
            createdAt: new Date().toISOString(),
          };
          await atomicJSON(
            join(this.meta, m.filename + ".transcript.json"),
            transcript,
          );
          await this.lock(m.filename, async () => {
            m = await this.readMeta(m.filename);
            m.transcript = {
              version: 2,
              status: "ready",
              createdAt: transcript.createdAt,
              model,
              wordCount: words.length,
            };
            await this.saveMeta(m);
          });
        } catch (e) {
          await this.lock(m.filename, async () => {
            m = await this.readMeta(m.filename);
            if (m) {
              m.transcript = {
                ...m.transcript,
                status: "failed",
                error: "Transcription failed. Please retry.",
              };
              await this.saveMeta(m);
            }
          });
          throw new HttpError(502, "Transcription failed. Please retry.");
        }
      });
    })().finally(() => {
      this.release(m.filename);
      this.transcriptions.delete(m.filename);
    });
    this.transcriptions.set(m.filename, task);
    return task;
  },
  async transcriptFile(req, res, m, format) {
    let t = await readJSON(join(this.meta, m.filename + ".transcript.json"));
    if (!t && m.version === 1 && format === "md") {
      const legacy = join(this.meta, m.filename + ".transcript.md");
      if (await exists(legacy))
        return serveFile(
          req,
          res,
          legacy,
          "text/markdown; charset=utf-8",
          m.filename + ".md",
        );
    }
    if (!t) throw new HttpError(404, "Transcript not found");
    const timestamp = (n, separator = ".") => {
      const ms = Math.round(n * 1000);
      return `${String(Math.floor(ms / 3600000)).padStart(2, "0")}:${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}${separator}${String(ms % 1000).padStart(3, "0")}`;
    };
    let body, contentType;
    if (format === "json") {
      body = JSON.stringify(t);
      contentType = "application/json";
    } else if (format === "md") {
      body = `# ${textName(m.displayName)}\n\n${t.text}\n`;
      contentType = "text/markdown; charset=utf-8";
    } else if (format === "vtt" || format === "srt") {
      body =
        (format === "vtt" ? "WEBVTT\n\n" : "") +
        t.segments
          .map(
            (s, i) =>
              `${format === "srt" ? i + 1 + "\n" : ""}${timestamp(s.start, format === "srt" ? "," : ".")} --> ${timestamp(s.end, format === "srt" ? "," : ".")}\n${s.text.replace(/[\r\n]+/g, " ")}\n`,
          )
          .join("\n");
      contentType = "text/plain; charset=utf-8";
    } else if (format === "docx") {
      body = await Packer.toBuffer(
        new Document({
          creator: "Screenrecorder",
          title: m.displayName,
          sections: [
            {
              children: [
                new Paragraph({ text: m.displayName, heading: "Heading1" }),
                ...(t.segments.length
                  ? t.segments
                  : [{ start: 0, text: t.text }]
                ).map(
                  (s) =>
                    new Paragraph({
                      children: [
                        new TextRun({
                          text: timestamp(s.start) + "  ",
                          bold: true,
                        }),
                        new TextRun(s.text),
                      ],
                    }),
                ),
              ],
            },
          ],
        }),
      );
      contentType =
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    } else throw new HttpError(404, "Not found");
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": Buffer.byteLength(body),
      "Content-Disposition": `attachment; filename="${m.filename}.${format}"`,
    });
    res.end(req.method === "HEAD" ? undefined : body);
  },
};
