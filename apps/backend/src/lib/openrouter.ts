import { MODEL_IDS } from "@clinical/shared";
import type { Settings } from "./config.js";
export type Message = {
  role: "system" | "user" | "assistant";
  content: string;
  images?: { caption: string; url: string }[];
};
export interface Reply {
  content: string;
  requested_model: string;
  returned_model: string;
  provider: string | null;
  generation_id: string | null;
  usage: Record<string, unknown>;
  latency_ms: number;
}
export interface Provider {
  complete(model: string, messages: Message[], json?: boolean): Promise<Reply>;
}
type ProviderDiagnostic = { reason: string; requestId?: string };
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly diagnostic?: ProviderDiagnostic,
  ) {
    super(message);
  }
}

type ErrorEnvelope = {
  code?: unknown;
  message?: unknown;
  metadata?: { error_type?: unknown };
};
export function responseError(
  response: Response,
  error?: ErrorEnvelope | null,
): ProviderError {
  const status = response.ok ? error?.code : response.status;
  const problem =
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
      ? `openrouter_http_${status}`
      : "openrouter_response_error";
  // Error text and upstream metadata may echo a prompt or credentials.
  const type = error?.metadata?.error_type;
  const message = typeof error?.message === "string" ? error.message : "";
  let reason = "unspecified";
  if (type === "content_policy_violation" || type === "refusal") reason = type;
  else if (/moderation|content policy|prompt injection/i.test(message))
    reason = "content_policy_violation";
  else if (/budget|credit|spend(?:ing)? limit|key limit/i.test(message))
    reason = "budget";
  else if (/guardrail/i.test(message)) reason = "guardrail";
  else if (/region|geograph|country/i.test(message)) reason = "region";
  else if (/disabled|suspended|banned/i.test(message))
    reason = "access_disabled";
  else if (
    typeof type === "string" &&
    /^(authentication|authorization|permission_denied|payment_required|rate_limit_exceeded|provider_unavailable|provider_overloaded|insufficient_credits|invalid_request|timeout|server|unmapped)$/.test(
      type,
    )
  )
    reason = type;
  else if (
    /permission|not authorized|unauthorized|access denied/i.test(message)
  )
    reason = "permission_denied";
  const id =
    response.headers.get("x-request-id") ?? response.headers.get("cf-ray");
  return new ProviderError(problem, {
    reason,
    ...(id && /^[a-zA-Z0-9._:-]{1,128}$/.test(id) ? { requestId: id } : {}),
  });
}
export class OpenRouter implements Provider {
  constructor(
    private settings: Settings,
    private transport: typeof fetch = fetch,
    private allowedModels: readonly string[] = MODEL_IDS,
    private sampling: {
      reasoning?: { effort: "max" | "high" };
      temperature?: number;
    } = {},
  ) {}
  async complete(
    model: string,
    messages: Message[],
    json = false,
  ): Promise<Reply> {
    if (!this.allowedModels.includes(model))
      throw new ProviderError("model_not_allowed");
    if (!this.settings.openrouterKey)
      throw new ProviderError("openrouter_not_configured");
    const started = performance.now();
    try {
      // A timed-out call may already have been billed. Never automatically replay it.
      const response = await this.transport(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          method: "POST",
          signal: AbortSignal.timeout(this.settings.llmTimeout),
          headers: {
            Authorization: `Bearer ${this.settings.openrouterKey}`,
            "Content-Type": "application/json",
            "X-OpenRouter-Title": "Clinical Reasoning Study",
          },
          body: JSON.stringify({
            model,
            messages: messages.map(({ role, content, images }) => ({
              role,
              content: images?.length
                ? [
                    { type: "text", text: content },
                    ...images.flatMap(({ caption, url }) => [
                      { type: "text", text: caption },
                      { type: "image_url", image_url: { url } },
                    ]),
                  ]
                : content,
            })),
            max_tokens: this.settings.maxTokens,
            ...this.sampling,
            provider: { allow_fallbacks: false, require_parameters: true },
            ...(json ? { response_format: { type: "json_object" } } : {}),
          }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw responseError(response, body?.error);
      }
      const data = (await response.json()) as any;
      if (data.error) throw responseError(response, data.error);
      const choice = data.choices?.[0];
      if (
        typeof choice?.message?.content !== "string" ||
        !choice.message.content.trim()
      )
        throw new ProviderError("empty_completion");
      if (choice.finish_reason !== "stop")
        throw new ProviderError("incomplete_completion");
      if (data.model !== model) throw new ProviderError("unexpected_model");
      return {
        content: choice.message.content,
        requested_model: model,
        returned_model: data.model,
        provider: data.provider ?? null,
        generation_id: data.id ?? null,
        usage: data.usage ?? {},
        latency_ms: Math.round(performance.now() - started),
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (
        error instanceof Error &&
        ["TimeoutError", "AbortError"].includes(error.name)
      )
        throw new ProviderError("openrouter_timeout");
      throw new ProviderError("openrouter_network_or_response_error");
    }
  }
}
