import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { completeWithProvider } from "../lib/ai-provider.ts";

const originalFetch = globalThis.fetch;
const errorTestInputs = [
  { provider: "openai", model: "test", apiKey: "browser-only-key" },
  {
    provider: "openai-compatible",
    model: "test",
    apiKey: "browser-only-key",
    baseUrl: "https://provider.example/v1",
  },
  { provider: "anthropic", model: "test", apiKey: "browser-only-key" },
  { provider: "gemini", model: "test", apiKey: "browser-only-key" },
  { provider: "ollama", model: "llama3.2", apiKey: "", baseUrl: "http://localhost:11434/v1" },
];
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("sends OpenAI requests directly to the provider with the key in the header", async () => {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  };

  const result = await completeWithProvider({
    provider: "openai",
    model: "test-model",
    apiKey: "browser-only-key",
    messages: [{ role: "user", content: "hello" }],
  });

  assert.equal(result, "OK");
  assert.equal(request.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(request.options.headers.Authorization, "Bearer browser-only-key");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.options.body.includes("browser-only-key"), false);
});

test("sends Gemini keys in a header rather than the request URL", async () => {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] });
  };

  const result = await completeWithProvider({
    provider: "gemini",
    model: "test-model",
    apiKey: "browser-only-key",
    messages: [{ role: "user", content: "hello" }],
  });

  assert.equal(result, "OK");
  assert.equal(new URL(request.url).search, "");
  assert.equal(request.options.headers["x-goog-api-key"], "browser-only-key");
});

test("sends Anthropic requests directly with separate system instructions", async () => {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return Response.json({ content: [{ type: "text", text: "OK" }] });
  };
  const result = await completeWithProvider({
    provider: "anthropic",
    model: "claude-test",
    apiKey: "browser-only-key",
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "hello" },
    ],
  });
  assert.equal(result, "OK");
  assert.equal(request.url, "https://api.anthropic.com/v1/messages");
  assert.equal(request.options.headers["x-api-key"], "browser-only-key");
  assert.equal(request.options.body.includes("browser-only-key"), false);
  assert.deepEqual(JSON.parse(request.options.body).messages, [{ role: "user", content: "hello" }]);
  assert.equal(JSON.parse(request.options.body).system, "Be brief.");
});

test("uses selected OpenAI-compatible model and endpoint", async () => {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  };
  await completeWithProvider({
    provider: "openai-compatible",
    model: "custom-model",
    apiKey: "browser-only-key",
    baseUrl: "https://provider.example/api/v1/",
    messages: [{ role: "user", content: "hello" }],
  });
  assert.equal(request.url, "https://provider.example/api/v1/chat/completions");
  assert.equal(JSON.parse(request.options.body).model, "custom-model");
});

test("does not expose provider error content for invalid keys or rate limits", async () => {
  for (const input of errorTestInputs) {
    for (const status of [401, 429]) {
      globalThis.fetch = async () => Response.json(
        { error: { message: `Rejected browser-only-key (${status})` } },
        { status },
      );
      await assert.rejects(
        completeWithProvider({ ...input, messages: [{ role: "user", content: "hello" }] }),
        (error) => {
          assert.equal(error.message.includes("browser-only-key"), false);
          assert.equal(error.message.includes("Rejected"), false);
          assert.match(error.message, new RegExp(`Provider error \\(${status}\\)`));
          return true;
        },
      );
    }
  }
});

test("reports CORS/network failures without exposing the key", async () => {
  for (const input of errorTestInputs) {
    globalThis.fetch = async () => { throw new TypeError("CORS failed for browser-only-key"); };
    await assert.rejects(
      completeWithProvider({ ...input, messages: [{ role: "user", content: "hello" }] }),
      (error) => {
        assert.equal(error.message.includes("browser-only-key"), false);
        assert.match(error.message, /CORS settings/);
        return true;
      },
    );
  }
});

test("reports request timeout without exposing the key", async () => {
  for (const input of errorTestInputs) {
    globalThis.fetch = async (_url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      throw new DOMException("timed out", "TimeoutError");
    };
    await assert.rejects(
      completeWithProvider({ ...input, messages: [{ role: "user", content: "hello" }] }),
      (error) => {
        assert.equal(error.message.includes("browser-only-key"), false);
        assert.match(error.message, /timed out/);
        return true;
      },
    );
  }
});

test("rejects non-HTTPS custom provider endpoints before making a request", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("must not run");
  };

  await assert.rejects(
    completeWithProvider({
      provider: "openai-compatible",
      model: "model",
      apiKey: "browser-only-key",
      baseUrl: "http://provider.example/v1",
      messages: [{ role: "user", content: "hello" }],
    }),
    /must use HTTPS/,
  );
  assert.equal(called, false);
});

test("allows Ollama only on an explicit loopback URL and sends no key", async () => {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  };
  const result = await completeWithProvider({
    provider: "ollama",
    model: "llama3.2",
    apiKey: "",
    baseUrl: "http://localhost:11434/v1",
    messages: [{ role: "user", content: "hello" }],
  });
  assert.equal(result, "OK");
  assert.equal(request.url, "http://localhost:11434/v1/chat/completions");
  assert.equal("Authorization" in request.options.headers, false);
  await assert.rejects(
    completeWithProvider({
      provider: "ollama",
      model: "llama3.2",
      apiKey: "",
      baseUrl: "http://10.0.0.2:11434/v1",
      messages: [{ role: "user", content: "hello" }],
    }),
    /loopback address/,
  );
});

test("requires explicit consent before including local document passages in BYOK requests", async () => {
  let requestBody = "";
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls += 1;
    requestBody = options.body;
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  };
  const base = {
    provider: "openai",
    model: "test-model",
    apiKey: "browser-only-key",
    messages: [{ role: "user", content: "Explain this topic." }],
    documentContext: { passages: ["Local passage with source page 4."], explicitConsent: false },
  };
  await assert.rejects(completeWithProvider(base), /Confirm that you want to send selected document passages/);
  assert.equal(calls, 0);
  await completeWithProvider({ ...base, documentContext: { ...base.documentContext, explicitConsent: true } });
  assert.equal(calls, 1);
  assert.match(requestBody, /Local passage with source page 4/);
});
