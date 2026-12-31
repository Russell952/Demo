/**
 * Step planning: one OpenAI-compatible model request reads the visible page
 * and proposes 5 to 10 demo steps. Output is validated at runtime — model
 * output is never trusted just because it is JSON.
 */
import { STEP_ACTIONS, type StepAction } from "@demo/shared";
import { config } from "../config/index.js";
import type { PageSnapshot } from "../demo/page-actions.js";

export interface PlanStep {
  label: string;
  action: StepAction;
  target: string;
  value: string | null;
  verify: string | null;
}

const SYSTEM_PROMPT = `You plan short product demo videos. You receive the goal and a snapshot of the visible page (URL, title, visible text, and interactable elements with ready-to-use selectors).
Propose 5 to 10 steps that a real user would do to reach the goal in this app.

Return ONLY JSON: {"steps":[{"label":"...","action":"click|type|select|wait|scroll","target":"...","value":"...","verify":"..."}]}

Rules:
- action is one of: click, type, select, wait, scroll.
- target MUST be copied exactly from the provided elements[].selector list for click/type/select. Use "page" for wait and scroll, or a selector from the list to scroll to a specific element.
- value: the text to type for type, the option value or label for select, milliseconds for wait (500-5000), pixels for scroll (e.g. 400). Use "" for click.
- verify: short visible text (1-5 words) that should appear on the page after the step, when applicable (for example a new record name or confirmation). Use "" if nothing new should appear.
- label is a short caption shown in the video (max 70 characters), for example "Add the client Acme Ltd".
- Use realistic sample data in values (names, titles, emails). Do not use real personal data.
- Do not invent selectors. If the page is a login screen, plan to sign in with the login fields.`;

function extractContent(data: unknown): string {
  const obj = data as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = obj?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : ""))
      .join("");
  }
  throw new Error("Model response had no message content");
}

async function chat(systemPrompt: string, userPrompt: string): Promise<string> {
  if (!config.aiApiKey) throw new Error("AI_API_KEY is not configured");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), config.aiCallTimeoutMs);
  try {
    const res = await fetch(`${config.aiBaseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.aiApiKey}`,
      },
      signal: abort.signal,
      body: JSON.stringify({
        model: config.aiModel,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.2,
        ...(config.aiMaxOutputTokens ? { max_tokens: config.aiMaxOutputTokens } : {}),
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Model request failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("Model response was not valid JSON");
    }
    return extractContent(data);
  } catch (err) {
    if (abort.signal.aborted) throw new Error(`Model request timed out after ${config.aiCallTimeoutMs}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Return the first complete JSON object in text: from the first `{` to its
 * matching `}`. Braces inside strings and escaped characters are ignored.
 * Anything after the object (text or more JSON) is not included.
 */
function firstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function parseJsonLoose(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  const raw = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(raw);
  } catch {
    const candidate = firstJsonObject(raw);
    if (candidate) {
      try {
        return JSON.parse(candidate);
      } catch {
        // Fall through to the clear error below.
      }
    }
    throw new Error("Model output was not valid JSON");
  }
}

/** Validate model output. Throws a descriptive error when it cannot be used. */
export function validatePlanSteps(raw: unknown): PlanStep[] {
  const obj = raw as { steps?: unknown };
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.steps)) {
    throw new Error("Model output must be an object with a steps array");
  }
  const steps: PlanStep[] = [];
  for (const [i, item] of obj.steps.entries()) {
    if (item === null || typeof item !== "object") throw new Error(`steps[${i}] is not an object`);
    const s = item as Record<string, unknown>;
    const action = typeof s.action === "string" ? s.action.trim().toLowerCase() : "";
    if (!(STEP_ACTIONS as string[]).includes(action)) {
      throw new Error(`steps[${i}].action must be one of ${STEP_ACTIONS.join(", ")}`);
    }
    let target = typeof s.target === "string" ? s.target.trim() : "";
    if (action === "wait" || action === "scroll") {
      if (!target) target = "page";
    }
    if (!target) throw new Error(`steps[${i}].target is required`);
    if (target.length > 300) throw new Error(`steps[${i}].target is too long`);
    const rawValue = s.value === undefined || s.value === null ? "" : String(s.value);
    let value: string | null = rawValue.trim() === "" ? null : rawValue;
    if (action === "type" || action === "select") {
      if (!value) throw new Error(`steps[${i}] ${action} requires a non-empty value`);
      if (value.length > 500) throw new Error(`steps[${i}].value is too long`);
    } else if (action === "wait") {
      const ms = Math.min(10_000, Math.max(200, parseInt(value ?? "1000", 10) || 1000));
      value = String(ms);
    } else if (action === "scroll") {
      const px = Math.min(3000, Math.max(-3000, parseInt(value ?? "400", 10) || 400));
      value = String(px);
    } else {
      value = null;
    }
    let label = typeof s.label === "string" ? s.label.trim() : "";
    if (!label) label = `${action} ${target}`;
    label = label.slice(0, 70);
    const verify = typeof s.verify === "string" && s.verify.trim() ? s.verify.trim().slice(0, 120) : null;
    steps.push({ label, action: action as StepAction, target, value, verify });
  }
  if (steps.length < 5) throw new Error(`Expected 5 to 10 steps, got ${steps.length}`);
  if (steps.length > 10) throw new Error(`Expected 5 to 10 steps, got ${steps.length}`);
  return steps;
}

export async function proposeSteps(goal: string, snapshot: PageSnapshot): Promise<PlanStep[]> {
  const userPrompt = JSON.stringify(
    {
      goal,
      page: {
        url: snapshot.url,
        title: snapshot.title,
        visibleText: snapshot.text,
        elements: snapshot.elements,
      },
    },
    null,
    2
  );
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt =
      attempt === 0
        ? userPrompt
        : `${userPrompt}\n\nYour previous answer was invalid: ${lastError?.message}. Return valid JSON with 5 to 10 steps that follow every rule.`;
    try {
      const content = await chat(SYSTEM_PROMPT, prompt);
      const parsed = parseJsonLoose(content);
      return validatePlanSteps(parsed);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error("Planning failed");
}
