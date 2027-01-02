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
- target MUST be copied exactly from the provided elements[].selector list for click/type/select. Use "page" for wait and scroll, or a selector from the list to scroll to a specific element. Never click a control that is not in elements[] (for example an invented "View all" link).
- value: the text to type for type, the option value or label for select, milliseconds for wait (500-5000), pixels for scroll (e.g. 400). Use "" for click.
- verify: a check that must come from the page snapshot. Either quote visible text exactly as it appears in visibleText (1-5 words), or write "selector:" followed by a selector copied exactly from elements[].selector. Use "" if nothing should be checked. Never invent text, roles, selectors, empty-state messages, or counts that are not in the snapshot (for example "0 No projects yet").
- For the Rayern app (dashboard, Clients, Projects, Tasks, Deliverables, Documents, Meetings): prefer the real sidebar navigation links that appear in elements[]. Do not invent "View all" links or extra buttons. After a navigation click, use "" for verify unless the destination text is already in the snapshot.
- label is a short caption shown in the video (max 70 characters), for example "Add the client Acme Ltd".
- Use realistic sample data in values (names, titles, emails). Do not use real personal data.
- Recording starts on the signed-in dashboard after login. Never plan login steps: do not type into email or password fields and do not click Sign in, Log in, or similar submit controls.`;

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

const VERIFY_SELECTOR_PREFIX = "selector:";

/** Text name from a `text="..."` target, or null. */
function textTargetName(target: string): string | null {
  const t = target.trim();
  if (!/^text\s*=/i.test(t)) return null;
  let name = t.slice(t.indexOf("=") + 1).trim();
  if ((name.startsWith('"') && name.endsWith('"')) || (name.startsWith("'") && name.endsWith("'"))) {
    name = name.slice(1, -1);
  }
  return name.trim() || null;
}

/** Name from a `role=link[name="..."]` target, or null. */
function roleTargetName(target: string): string | null {
  const m = target.trim().match(/^role\s*=\s*[a-z]+\s*\[\s*name\s*=\s*["']?([^"'\]]+)["']?\s*\]/i);
  return m ? m[1].trim() : null;
}

/** True when a target looks like a CSS selector rather than plain text. */
function looksLikeSelector(target: string): boolean {
  return /[#.[>:=]/.test(target) || /^[a-z][a-z0-9-]*\s/i.test(target);
}

/**
 * Map a model target to an observed element selector. Returns the same target
 * when it is already observed, an observed element selector when the text,
 * name, or href matches one, or null when the page never showed it.
 */
function repairTarget(rawTarget: string, snapshot: PageSnapshot): string | null {
  const elements = snapshot.elements ?? [];
  const target = rawTarget.trim();
  if (elements.length === 0) return target;
  if (elements.some((e) => e.selector === target)) return target;
  const name = textTargetName(target) ?? roleTargetName(target) ?? (looksLikeSelector(target) ? null : target);
  if (!name) return null;
  const norm = normalizeForMatch(name);
  if (!norm) return null;
  const equals = elements.find(
    (e) => normalizeForMatch(e.text) === norm || normalizeForMatch(e.ariaLabel ?? "") === norm
  );
  if (equals) return equals.selector;
  const partial = elements.find((e) => {
    const t = normalizeForMatch(e.text);
    const a = normalizeForMatch(e.ariaLabel ?? "");
    return Boolean((t && (t.includes(norm) || norm.includes(t))) || (a && (a.includes(norm) || norm.includes(a))));
  });
  return partial ? partial.selector : null;
}

function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Find the exact original slice of `haystack` that matches the normalized
 * `needleNorm`. Returns null when the needle is not present.
 */
function exactExcerpt(haystack: string, needleNorm: string): string | null {
  let norm = "";
  const src: number[] = [];
  let lastWasSpace = true;
  for (let i = 0; i < haystack.length; i++) {
    const ch = haystack[i];
    if (/\s/.test(ch)) {
      if (lastWasSpace) continue;
      norm += " ";
      src.push(i);
      lastWasSpace = true;
    } else {
      norm += ch.toLowerCase();
      src.push(i);
      lastWasSpace = false;
    }
  }
  while (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    src.pop();
  }
  const at = norm.indexOf(needleNorm);
  if (at < 0) return null;
  return haystack.slice(src[at], src[at + needleNorm.length - 1] + 1);
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have", "in", "is", "it", "its",
  "of", "on", "or", "that", "the", "this", "to", "was", "were", "with", "you", "your",
]);

function significantWords(text: string): string[] {
  return normalizeForMatch(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function wordMatches(a: string, b: string): boolean {
  if (a === b) return true;
  return (a.length >= 4 && b.startsWith(a)) || (b.length >= 4 && a.startsWith(b));
}

/**
 * Repair an invented verify text: find a real snapshot line that contains the
 * same key words. Returns the exact snapshot text, or null when no line fits.
 */
function repairVerifyText(verify: string, snapshot: PageSnapshot): string | null {
  const words = significantWords(verify);
  if (words.length === 0) return null;
  const candidates: string[] = [];
  for (const line of snapshot.text.split(/\n+/)) {
    const clean = line.replace(/\s+/g, " ").trim();
    if (clean) candidates.push(clean);
  }
  for (const el of snapshot.elements ?? []) {
    for (const t of [el.text, el.ariaLabel]) {
      if (!t) continue;
      const clean = t.replace(/\s+/g, " ").trim();
      if (clean) candidates.push(clean);
    }
  }
  for (const cand of candidates) {
    if (cand.length > 120) continue;
    const tokens = normalizeForMatch(cand)
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    if (words.every((w) => tokens.some((t) => wordMatches(w, t)))) return cand;
  }
  return null;
}

/**
 * Keep a verify check only when it comes from the snapshot: exact visible text
 * (repaired to the exact snapshot text), or a selector taken from the snapshot.
 * Never keep an invented phrase: return null when nothing real matches.
 */
function repairVerify(rawVerify: string, snapshot: PageSnapshot): string | null {
  const verify = rawVerify.trim().slice(0, 120);
  if (!verify) return null;
  const elements = snapshot.elements ?? [];
  if (verify.startsWith(VERIFY_SELECTOR_PREFIX)) {
    const selector = verify.slice(VERIFY_SELECTOR_PREFIX.length).trim();
    if (selector && elements.some((e) => e.selector === selector)) return `${VERIFY_SELECTOR_PREFIX}${selector}`;
    return null;
  }
  if (elements.some((e) => e.selector === verify)) return `${VERIFY_SELECTOR_PREFIX}${verify}`;
  const haystack = [snapshot.text, ...elements.flatMap((e) => [e.text, e.ariaLabel ?? ""])].join("\n");
  const needle = normalizeForMatch(verify);
  if (needle && normalizeForMatch(haystack).includes(needle)) {
    const excerpt = exactExcerpt(haystack, needle);
    if (excerpt && excerpt.length <= 120) return excerpt;
    return verify;
  }
  return repairVerifyText(verify, snapshot);
}

const signInControlRe = /\b(sign\s*in|signin|log\s*in|login|sign\s*on|signing\s+in)\b/i;
const loginFieldTokenRe = /(^|[^a-z0-9-])(e-?mail|username|user-?name|user-?email|login-?e-?mail)(?=$|[^a-z0-9-])/i;

/** True when a step types into or picks from a login field (email, password, username). */
function isLoginFieldStep(step: PlanStep): boolean {
  if (step.action !== "type" && step.action !== "select") return false;
  return loginFieldTokenRe.test(step.target) || /password|passwd|passcode/i.test(step.target);
}

/** True when a step clicks a sign-in or log-in submit control. */
function isSignInClickStep(step: PlanStep): boolean {
  if (step.action !== "click") return false;
  return signInControlRe.test(step.target) || signInControlRe.test(step.label);
}

/** True when a step belongs to login: the video starts at the dashboard. */
export function isLoginStep(step: PlanStep): boolean {
  return isLoginFieldStep(step) || isSignInClickStep(step);
}

/** Validate model output. Throws a descriptive error when it cannot be used. */
export function validatePlanSteps(raw: unknown, snapshot?: PageSnapshot): PlanStep[] {
  const obj = raw as { steps?: unknown };
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.steps)) {
    throw new Error("Model output must be an object with a steps array");
  }
  const steps: PlanStep[] = [];
  let removedLoginSteps = 0;
  const droppedTargets: string[] = [];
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
    // Only act on elements the planner actually saw on the page.
    const needsObservedTarget =
      action === "click" ||
      action === "type" ||
      action === "select" ||
      (action === "scroll" && target !== "page");
    if (snapshot && needsObservedTarget) {
      const repaired = repairTarget(target, snapshot);
      if (!repaired) {
        droppedTargets.push(target.slice(0, 60));
        continue;
      }
      target = repaired;
    }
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
    let verify = typeof s.verify === "string" && s.verify.trim() ? s.verify.trim().slice(0, 120) : null;
    if (verify && snapshot) verify = repairVerify(verify, snapshot);
    const step: PlanStep = { label, action: action as StepAction, target, value, verify };
    // Login steps are never allowed: the recording starts on the dashboard.
    if (isLoginStep(step)) {
      removedLoginSteps++;
      continue;
    }
    steps.push(step);
  }
  if (steps.length === 0) {
    throw new Error(
      removedLoginSteps > 0
        ? "The plan had only login steps. The recording starts at the dashboard, so login steps are not allowed."
        : "The plan had no valid steps"
    );
  }
  if (removedLoginSteps > 0 && steps.length < 5) {
    throw new Error(
      `The plan had ${removedLoginSteps} login step(s), which were removed. Only ${steps.length} valid steps remain; expected 5 to 10.`
    );
  }
  if (steps.length < 5) {
    const dropped = droppedTargets.length > 0 ? ` (dropped targets not on the observed page: ${droppedTargets.join(", ")})` : "";
    throw new Error(`Expected 5 to 10 steps, got ${steps.length}${dropped}`);
  }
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
      return validatePlanSteps(parsed, snapshot);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error("Planning failed");
}
