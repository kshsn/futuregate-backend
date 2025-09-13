// server.js — Future Gate backend (Express)
// ========================================
import express from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import fetch from "node-fetch";
import { z } from "zod";

const app = express();
app.use(express.json({ limit: "1mb" }));

// CORS: allow only your frontend origins (comma-separated)
const ALLOWED = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || ALLOWED.length === 0 || ALLOWED.includes(origin)) return cb(null, true);
      return cb(new Error("Not allowed by CORS"));
    },
  })
);

// Basic rate limiting (tune for prod)
app.use(rateLimit({ windowMs: 60_000, max: 60 }));

// Model aliases (JS only — no TS types here)
const MODEL_ALIAS = {
  "gate-4": "gpt-4.1",
  "gate-4-mini": "gpt-4.1-mini",
  "gate-4o-mini": "gpt-4o-mini",
};

// Request body schema
const ChatSchema = z.object({
  query: z.string().min(1),
  model: z.string().default("gate-4-mini"),
  stream: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
});

// Health
app.get("/futuregate/health", (_req, res) => {
  res.json({ ok: true, modelAliases: Object.keys(MODEL_ALIAS) });
});

// Chat
app.post("/futuregate/chat", async (req, res) => {
  const parsed = ChatSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body", details: parsed.error.format() });
  }

  const { query, model, stream = false, temperature = 0.7 } = parsed.data;
  const openaiKey = process.env.OPENAI_API_KEY;
  if (!openaiKey) return res.status(500).json({ error: "Missing OPENAI_API_KEY" });

  const resolvedModel = MODEL_ALIAS[model] || model;

  const baseBody = {
    model: resolvedModel,
    temperature,
    messages: [
      { role: "system", content: "You are Future Gate, a concise helpful assistant." },
      { role: "user", content: query },
    ],
  };

  // Non-streaming
  if (!stream) {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openaiKey}`,
      },
      body: JSON.stringify({ ...baseBody, stream: false }),
    });
    const text = await r.text();
    res.status(r.status).type("application/json").send(text);
    return;
  }

  // Streaming (SSE)
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  try {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openaiKey}`,
      },
      body: JSON.stringify({ ...baseBody, stream: true }),
    });

    if (!r.ok || !r.body) {
      res.write(`data: ${JSON.stringify({ error: "Upstream error", status: r.status })}\n\n`);
      return res.end();
    }

    const reader = r.body.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      // Relay lines as-is; ensure blank line separation for SSE
      for (const line of chunk.split("\n")) {
        if (!line.trim()) continue;
        res.write(`${line}\n`);
      }
    }
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (e) {
    res.write(`data: ${JSON.stringify({ error: e.message || "stream error" })}\n\n`);
    res.end();
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Future Gate backend running on :${PORT}`));
