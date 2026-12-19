import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState, useEffect, useRef } from "react";
import { Input } from "@/components/ui/Input";
import { Checkbox } from "@/components/ui/Checkbox";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Copy, Send, WrapText } from "lucide-react";
import { highlightJson } from "./JsonHighlighter";
import type { ApiEndpoint, ApiParam } from "@/lib/apiRegistry";

interface RequestBuilderProps {
  endpoint: ApiEndpoint;
  baseUrl: string;
  apiKey: string;
  onSendRequest: (
    response: { status: number; data: unknown; time: number },
    requestInfo?: { formData: Record<string, unknown>; mode: "form" | "json"; jsonBody: string }
  ) => void;
}

const getMethodColor = (method: string) => {
  switch (method) {
    case "GET": return "success" as const;
    case "DELETE": return "error" as const;
    case "PUT": return "warning" as const;
    default: return "info" as const;
  }
};

export function RequestBuilder({ endpoint, baseUrl, apiKey, onSendRequest }: RequestBuilderProps) {
  const [formData, setFormData] = useState<Record<string, unknown>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [mode, setMode] = useState<"form" | "json">("form");
  const [jsonBody, setJsonBody] = useState(() => buildJsonTemplate(endpoint));
  const [showCopied, setShowCopied] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [shakeBtn, setShakeBtn] = useState(false);

  // Reset state when endpoint changes
  useEffect(() => {
    setFormData({});
    setErrors({});
    setJsonError(null);
    setJsonBody(buildJsonTemplate(endpoint));
    setMode("form");
  }, [endpoint]);

  const clearFieldError = (name: string) => {
    if (errors[name]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
  };

  const handleFieldChange = (name: string, value: unknown, parentKey?: string) => {
    clearFieldError(parentKey ? `${parentKey}.${name}` : name);
    setFormData((prev) => {
      if (parentKey) {
        return {
          ...prev,
          [parentKey]: {
            ...(prev[parentKey] as Record<string, unknown> || {}),
            [name]: value,
          },
        };
      }
      return { ...prev, [name]: value };
    });
  };

  const buildRequestBody = () => {
    if (mode === "json") {
      try {
        return JSON.parse(jsonBody);
      } catch {
        return {};
      }
    }

    const body: Record<string, unknown> = {};
    endpoint.params
      .filter((p) => p.location === "body")
      .forEach((param) => {
        const value = formData[param.name];
        if (value !== undefined && value !== "") {
          if (param.type === "number") {
            body[param.name] = Number(value);
          } else if (param.type === "boolean") {
            body[param.name] = Boolean(value);
          } else if (param.type === "array") {
            try {
              body[param.name] = typeof value === "string" ? JSON.parse(value) : value;
            } catch {
              body[param.name] = [];
            }
          } else if (param.type === "object") {
            body[param.name] = typeof value === "string" ? tryParseJSON(value) : value;
          } else {
            body[param.name] = value;
          }
        }
      });
    return body;
  };

  const buildUrl = () => {
    const queryParams = endpoint.params
      .filter((p) => p.location === "query")
      .map((param) => {
        const value = formData[param.name];
        if (value !== undefined && value !== "") {
          return `${param.name}=${encodeURIComponent(String(value))}`;
        }
        return null;
      })
      .filter(Boolean)
      .join("&");

    const url = baseUrl + endpoint.path;
    return queryParams ? `${url}?${queryParams}` : url;
  };

  const buildCurlCommand = () => {
    const url = buildUrl();
    const headers = [`-H "X-API-Key: ${apiKey}"`];
    const method = endpoint.method;

    if (method === "POST" || method === "PUT" || method === "DELETE") {
      headers.push(`-H "Content-Type: application/json"`);
      const body = buildRequestBody();
      const bodyStr = Object.keys(body).length > 0
        ? ` \\\n  -d '${JSON.stringify(body, null, 2)}'`
        : "";
      return `curl -X ${method} ${url} \\\n  ${headers.join(" \\\n  ")}${bodyStr}`;
    }

    return `curl -X ${method} ${url} \\\n  ${headers.join(" \\\n  ")}`;
  };

  const handleCopyCurl = async () => {
    const curl = buildCurlCommand();
    await navigator.clipboard.writeText(curl);
    setShowCopied(true);
    setTimeout(() => setShowCopied(false), 2000);
  };

  const validateFields = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (mode === "json" && endpoint.method !== "GET") {
      try {
        JSON.parse(jsonBody);
      } catch {
        setJsonError(t`JSON inválido`);
        return false;
      }
    }

    if (mode === "form") {
      for (const param of endpoint.params) {
        const value = formData[param.name];
        const isEmpty = value === undefined || value === "" || value === null;

        if (param.required && isEmpty) {
          newErrors[param.name] = t`Campo obrigatório`;
          continue;
        }

        if (!isEmpty && param.type === "number") {
          if (isNaN(Number(value))) {
            newErrors[param.name] = t`Valor deve ser numérico`;
          }
        }

        if (!isEmpty && (param.type === "object" || param.type === "array") && !param.nested) {
          if (typeof value === "string" && value.trim()) {
            try {
              JSON.parse(value);
            } catch {
              newErrors[param.name] = t`JSON inválido`;
            }
          }
        }
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSend = async () => {
    if (!validateFields()) {
      setShakeBtn(true);
      setTimeout(() => setShakeBtn(false), 500);
      return;
    }

    setIsLoading(true);
    const startTime = performance.now();

    try {
      const url = buildUrl();
      const options: RequestInit = {
        method: endpoint.method,
        headers: {
          "X-API-Key": apiKey,
          "Content-Type": "application/json",
        },
      };

      if (endpoint.method !== "GET") {
        options.body = JSON.stringify(buildRequestBody());
      }

      const response = await fetch(url, options);
      const data = await response.json();
      const endTime = performance.now();

      onSendRequest(
        {
          status: response.status,
          data,
          time: Math.round(endTime - startTime),
        },
        { formData, mode, jsonBody }
      );
    } catch (error) {
      onSendRequest(
        {
          status: 0,
          data: { error: error instanceof Error ? error.message : t`Erro desconhecido` },
          time: 0,
        },
        { formData, mode, jsonBody }
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleJsonBlur = () => {
    if (jsonBody.trim()) {
      try {
        JSON.parse(jsonBody);
        setJsonError(null);
      } catch {
        setJsonError(t`JSON inválido`);
      }
    } else {
      setJsonError(null);
    }
  };

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(jsonBody);
      setJsonBody(JSON.stringify(parsed, null, 2));
      setJsonError(null);
    } catch {
      setJsonError(t`JSON inválido`);
    }
  };

  const renderFormField = (param: ApiParam, parentKey?: string) => {
    const fieldKey = parentKey ? `${parentKey}.${param.name}` : param.name;
    const value = parentKey
      ? ((formData[parentKey] as Record<string, unknown>)?.[param.name] ?? "")
      : (formData[param.name] ?? "");
    const fieldError = errors[fieldKey] || errors[param.name];

    if (param.enumValues) {
      return (
        <div key={fieldKey}>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            {param.name}
            <Badge variant="default" className="ml-2 text-caption px-1 py-0 font-normal">{param.type}</Badge>
            {param.required && <Badge variant="error" className="ml-1 text-caption px-1.5"><Trans>obrigatório</Trans></Badge>}
          </label>
          <select
            value={String(value)}
            onChange={(e) => handleFieldChange(param.name, e.target.value, parentKey)}
            className={`w-full bg-surface-raised border rounded-field px-3.5 py-2 text-base md:text-sm text-text-primary focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 ${
              fieldError ? "border-semantic-error" : "border-border-strong"
            }`}
          >
            <option value="">{t`Selecione...`}</option>
            {param.enumValues.map((enumVal) => (
              <option key={enumVal} value={enumVal}>
                {enumVal}
              </option>
            ))}
          </select>
          {fieldError && <p className="mt-1 text-caption text-semantic-error">{fieldError}</p>}
          <p className="mt-1 text-caption text-text-muted">{param.description}</p>
        </div>
      );
    }

    if (param.type === "boolean") {
      return (
        <div key={fieldKey} className="flex items-center gap-3">
          <Checkbox
            id={fieldKey}
            checked={Boolean(value)}
            onChange={(e) => handleFieldChange(param.name, e.target.checked, parentKey)}
            label={
              <span className="text-[13px] font-medium">
                {param.name}
                <Badge variant="default" className="ml-2 text-caption px-1 py-0 font-normal">boolean</Badge>
                {param.required && <Badge variant="error" className="ml-1 text-caption px-1.5"><Trans>obrigatório</Trans></Badge>}
              </span>
            }
          />
        </div>
      );
    }

    if (param.type === "object" && param.nested) {
      return (
        <div key={fieldKey} className="border border-border rounded-lg p-3 space-y-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-text-primary">{param.name}</span>
            <Badge variant="default" className="text-caption px-1 py-0 font-normal">object</Badge>
            {param.required && <Badge variant="error" className="text-caption px-1.5"><Trans>obrigatório</Trans></Badge>}
          </div>
          <p className="text-caption text-text-muted -mt-1">{param.description}</p>
          <div className="pl-3 space-y-3 border-l-2 border-border-subtle">
            {param.nested.map((nestedParam) => renderFormField(nestedParam, param.name))}
          </div>
        </div>
      );
    }

    if (param.type === "object" || param.type === "array") {
      return (
        <div key={fieldKey}>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            {param.name}
            <Badge variant="default" className="ml-2 text-caption px-1 py-0 font-normal">{param.type}</Badge>
            {param.required && <Badge variant="error" className="ml-1 text-caption px-1.5"><Trans>obrigatório</Trans></Badge>}
          </label>
          <textarea
            value={String(value)}
            onChange={(e) => handleFieldChange(param.name, e.target.value, parentKey)}
            onBlur={() => {
              const v = String(value).trim();
              if (v) {
                try { JSON.parse(v); clearFieldError(param.name); } catch { setErrors((prev) => ({ ...prev, [param.name]: "JSON inválido" })); }
              }
            }}
            placeholder={param.description}
            rows={3}
            className={`w-full bg-surface-raised border rounded-field px-3.5 py-2 text-base md:text-sm text-text-primary font-mono placeholder:text-text-muted focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 ${
              fieldError ? "border-semantic-error" : "border-border-strong"
            }`}
          />
          {fieldError && <p className="mt-1 text-caption text-semantic-error">{fieldError}</p>}
          <p className="mt-1 text-caption text-text-muted">JSON: {param.description}</p>
        </div>
      );
    }

    return (
      <div key={fieldKey}>
        <div className="flex items-center gap-2 mb-1">
          <span className="text-[13px] font-medium text-text-secondary">{param.name}</span>
          <Badge variant="default" className="text-caption px-1 py-0 font-normal">{param.type}</Badge>
          {param.required && <Badge variant="error" className="text-caption px-1.5"><Trans>obrigatório</Trans></Badge>}
        </div>
        <Input
          type={param.type === "number" ? "text" : "text"}
          value={String(value)}
          onChange={(e) => handleFieldChange(param.name, e.target.value, parentKey)}
          placeholder={param.description}
          error={fieldError}
          className="py-2"
        />
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col bg-surface-raised">
      {/* URL bar header */}
      <div className="px-3 py-2 border-b border-border space-y-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <Badge variant={getMethodColor(endpoint.method)} className="flex-shrink-0">
            {endpoint.method}
          </Badge>
          <span className="text-sm font-mono text-text-primary truncate">
            {endpoint.path}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {endpoint.method !== "GET" && (
            <div className="flex gap-0.5 bg-surface-sunken rounded-full p-0.5 flex-shrink-0">
              <button
                onClick={() => setMode("form")}
                className={`px-3 min-h-[44px] md:min-h-[28px] text-xs rounded-full transition-colors ${
                  mode === "form" ? "bg-brand-500 text-white" : "text-text-muted hover:text-text-secondary"
                }`}
              >
                <Trans>Form</Trans>
              </button>
              <button
                onClick={() => setMode("json")}
                className={`px-3 min-h-[44px] md:min-h-[28px] text-xs rounded-full transition-colors ${
                  mode === "json" ? "bg-brand-500 text-white" : "text-text-muted hover:text-text-secondary"
                }`}
              >
                JSON
              </button>
            </div>
          )}
          <div className="flex-1" />
          <Button variant="ghost" size="sm" onClick={handleCopyCurl} className="flex-shrink-0">
            <Copy size={14} />
            {showCopied ? t`Copiado!` : "cURL"}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSend}
            disabled={isLoading}
            className={`flex-shrink-0 ${shakeBtn ? "animate-shake" : ""}`}
          >
            <Send size={14} />
            {isLoading ? t`Enviando...` : t`Enviar`}
          </Button>
        </div>
        <p className="text-caption text-text-muted">{endpoint.description}</p>
      </div>

      {/* Form fields */}
      {mode === "json" && endpoint.method !== "GET" ? (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-1">
          <div className="flex items-center justify-between flex-shrink-0">
            <label className="block text-[13px] font-medium text-text-secondary">
              <Trans>Request Body (JSON)</Trans>
            </label>
            <button
              onClick={handleFormatJson}
              className="flex items-center gap-1 text-caption text-text-muted hover:text-text-secondary transition-colors"
            >
              <WrapText size={12} />
              <Trans>Formatar</Trans>
            </button>
          </div>
          <JsonEditorOverlay
            value={jsonBody}
            onChange={(v) => { setJsonBody(v); setJsonError(null); }}
            onBlur={handleJsonBlur}
            hasError={!!jsonError}
          />
          {jsonError && <p className="text-caption text-semantic-error flex-shrink-0">{jsonError}</p>}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3">
          <div className="space-y-3">
            {endpoint.params.map((param) => renderFormField(param))}
          </div>
        </div>
      )}
    </div>
  );
}

function JsonEditorOverlay({
  value,
  onChange,
  onBlur,
  hasError,
}: {
  value: string;
  onChange: (v: string) => void;
  onBlur: () => void;
  hasError: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  const handleScroll = () => {
    if (textareaRef.current && preRef.current) {
      preRef.current.scrollTop = textareaRef.current.scrollTop;
      preRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  // Try to highlight; fall back to plain escaped text if JSON is invalid mid-edit
  let highlighted: string;
  try {
    // Validate it's parseable, then highlight the raw text
    JSON.parse(value);
    highlighted = highlightJson(value);
  } catch {
    // Still highlight what we can — the regex handles partial JSON fine
    highlighted = highlightJson(value);
  }

  return (
    <div
      className={`relative flex-1 min-h-0 rounded-lg border overflow-hidden ${
        hasError ? "border-semantic-error" : "border-code-border focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/20"
      }`}
    >
      {/* Highlighted layer (behind) */}
      <pre
        ref={preRef}
        aria-hidden="true"
        className="absolute inset-0 m-0 p-3 text-[13px] leading-relaxed font-mono overflow-hidden whitespace-pre-wrap break-words bg-code-bg text-code-fg pointer-events-none"
        dangerouslySetInnerHTML={{ __html: highlighted + "\n" }}
      />
      {/* Editable textarea (on top, transparent text) */}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        onScroll={handleScroll}
        spellCheck={false}
        className="relative w-full h-full m-0 p-3 text-[13px] leading-relaxed font-mono bg-transparent text-transparent caret-code-fg resize-none outline-none whitespace-pre-wrap break-words"
      />
    </div>
  );
}

function buildJsonTemplate(endpoint: ApiEndpoint): string {
  const template: Record<string, unknown> = {};
  endpoint.params
    .filter((p) => p.location === "body")
    .forEach((param) => {
      if (param.nested) {
        const nested: Record<string, unknown> = {};
        param.nested.forEach((n) => {
          nested[n.name] = n.default || getDefaultValue(n.type);
        });
        template[param.name] = nested;
      } else {
        template[param.name] = param.default || getDefaultValue(param.type);
      }
    });
  return JSON.stringify(template, null, 2);
}

function getDefaultValue(type: string): unknown {
  switch (type) {
    case "string":
      return "";
    case "number":
      return 0;
    case "boolean":
      return false;
    case "array":
      return [];
    case "object":
      return {};
    default:
      return null;
  }
}

function tryParseJSON(str: string): unknown {
  try {
    return JSON.parse(str);
  } catch {
    return str;
  }
}
