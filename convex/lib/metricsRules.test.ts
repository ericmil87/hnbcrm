import { describe, expect, it } from "vitest";
import {
  addUtcDays,
  advanceDayStamp,
  countsForMetrics,
  isReplyDim,
  outboundDim,
  parseMetricsRollupFlag,
  utcDay,
  utcDaySpan,
  utcDayStart,
  utcHour,
} from "./metricsRules";
import {
  FAMILY_METRICS,
  METRICS,
  METRIC_KEYS,
  REPLY_TIME_BUCKETS,
  isMetricKey,
  leadSourceDim,
  replyTimeBucket,
  replyTimeDim,
} from "./metricsCatalog";
import { awaitingFromHistory } from "./metricsSource";

describe("env METRICS_ROLLUP", () => {
  it("ausente, off e valor desconhecido = desligado", () => {
    for (const raw of [undefined, "", "off", "OFF", "1", "true", "yes"]) {
      expect(parseMetricsRollupFlag(raw, "org1"), String(raw)).toBe(false);
    }
  });
  it("on = todas as contas; orgs: = só as listadas", () => {
    expect(parseMetricsRollupFlag("on", "org1")).toBe(true);
    expect(parseMetricsRollupFlag(" ON ", "org1")).toBe(true);
    expect(parseMetricsRollupFlag("orgs:org1, org2", "org2")).toBe(true);
    expect(parseMetricsRollupFlag("orgs:org1,org2", "org3")).toBe(false);
    expect(parseMetricsRollupFlag("orgs:", "org1")).toBe(false);
  });
  it("except: = todas menos as listadas (conta nova entra ligada)", () => {
    const A = "k17abcdefghij0123456789klmnop01";
    const B = "k17zyxwvutsrq9876543210zyxwvu02";
    expect(parseMetricsRollupFlag(`except:${A}, ${B}`, A)).toBe(false);
    expect(parseMetricsRollupFlag(`except:${A},${B}`, B)).toBe(false);
    expect(parseMetricsRollupFlag(`EXCEPT:${A}`, "k17novaorg0000000000000000000099")).toBe(true);
  });
  it("except: falha fechado sem nenhum id válido (vazio ou só lixo = desligado)", () => {
    const A = "k17abcdefghij0123456789klmnop01";
    expect(parseMetricsRollupFlag("except:", "org1")).toBe(false);
    expect(parseMetricsRollupFlag("except: , ,", A)).toBe(false);
    expect(parseMetricsRollupFlag("except:org1", "org1")).toBe(false);
    expect(parseMetricsRollupFlag("except:org1", A)).toBe(false);
    expect(parseMetricsRollupFlag(`except:${A.toUpperCase()}`, A)).toBe(false);
  });
  it("except: com qualquer entrada malformada desliga tudo (o id errado pode ser a conta a desligar)", () => {
    const A = "k17abcdefghij0123456789klmnop01";
    const B = "k17zyxwvutsrq9876543210ponmlk02";
    expect(parseMetricsRollupFlag(`except:lixo,${A}`, A)).toBe(false);
    expect(parseMetricsRollupFlag(`except:lixo,${A}`, "k17outraorg00000000000000000077")).toBe(false);
    expect(parseMetricsRollupFlag(`except:${A.slice(0, 10)},${B}`, A)).toBe(false);
  });

});

describe("dias UTC", () => {
  it("dia, hora, soma e faixa", () => {
    const at = Date.parse("2026-12-10T23:59:59Z");
    expect(utcDay(at)).toBe("2026-12-10");
    expect(utcHour(at)).toBe(23);
    expect(addUtcDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(utcDaySpan("2026-12-01", "2026-12-10")).toBe(10);
    expect(utcDaySpan("2026-12-10", "2026-12-01")).toBe(0);
  });
  it("recusa data que não existe", () => {
    expect(utcDayStart("2026-02-30")).toBeNull();
    expect(utcDayStart("10/12/2026")).toBeNull();
    expect(utcDayStart("2026-12-10")).toBe(Date.parse("2026-12-10T00:00:00Z"));
  });
});

describe("o que conta", () => {
  it("nota interna, histórico importado e aviso da agenda ficam de fora", () => {
    expect(countsForMetrics({ isInternal: true })).toBe(false);
    expect(countsForMetrics({ direction: "internal" })).toBe(false);
    expect(countsForMetrics({ metadata: { importedFromHistory: true } })).toBe(false);
    expect(countsForMetrics({ metadata: { schedNotice: { event: "reminder_day" } } })).toBe(false);
    expect(countsForMetrics({ isInternal: false, metadata: { via: "device" } })).toBe(true);
    // Balão seguinte da mesma resposta da IA: a primeira mensagem já contou.
    expect(countsForMetrics({ metadata: { agentRunId: "r", replyPart: 1 } })).toBe(false);
    expect(countsForMetrics({})).toBe(true);
  });

  it("quem falou: automática do aparelho, eco de outro app, boas-vindas e campanha não são resposta", () => {
    expect(outboundDim("human", { via: "device", autoReply: true })).toBe("auto");
    expect(outboundDim("human", { viaApp: "other" })).toBe("auto");
    expect(outboundDim("human", { viaApp: "page_inbox" })).toBe("auto");
    expect(outboundDim("ai", { inboundWelcome: { formId: "f" } })).toBe("auto");
    expect(outboundDim("human", { campaign: { campaignId: "c" } })).toBe("campaign");
    expect(outboundDim("human", { via: "device" })).toBe("human");
    expect(outboundDim("human", { autoReply: "true" })).toBe("human");
    expect(outboundDim("ai", undefined)).toBe("ai");
    expect(isReplyDim("ai")).toBe(true);
    expect(isReplyDim("human")).toBe(true);
    expect(isReplyDim("auto")).toBe(false);
    expect(isReplyDim("campaign")).toBe(false);
  });
});

describe("carimbo do dia da conversa", () => {
  it("cliente antes da IA: cada papel conta uma vez por dia; conv_both quando IA e pessoa se encontram", () => {
    const a = advanceDayStamp(undefined, "2026-12-10", "customer");
    expect(a).toEqual({ stamp: { day: "2026-12-10", flags: "c" }, bumps: ["conv_active"] });
    expect(advanceDayStamp(a.stamp!, "2026-12-10", "customer")).toEqual({ stamp: null, bumps: [] });
    const b = advanceDayStamp(a.stamp!, "2026-12-10", "ai");
    expect(b).toEqual({ stamp: { day: "2026-12-10", flags: "ca" }, bumps: ["conv_ai"] });
    const c = advanceDayStamp(b.stamp!, "2026-12-10", "human");
    expect(c).toEqual({ stamp: { day: "2026-12-10", flags: "cah" }, bumps: ["conv_human", "conv_both"] });
    expect(advanceDayStamp(c.stamp!, "2026-12-10", "ai")).toEqual({ stamp: null, bumps: [] });
  });
  it("só IA sem cliente no dia: a flag é gravada, nada conta (follow-up sem retorno)", () => {
    const a = advanceDayStamp(undefined, "2026-12-10", "ai");
    expect(a).toEqual({ stamp: { day: "2026-12-10", flags: "a" }, bumps: [] });
    expect(advanceDayStamp(a.stamp!, "2026-12-10", "ai")).toEqual({ stamp: null, bumps: [] });
    const h = advanceDayStamp(a.stamp!, "2026-12-10", "human");
    expect(h).toEqual({ stamp: { day: "2026-12-10", flags: "ah" }, bumps: [] });
  });
  it("IA antes do cliente: o que ficou pendente conta quando o cliente fala", () => {
    const a = advanceDayStamp(undefined, "2026-12-10", "ai");
    expect(advanceDayStamp(a.stamp!, "2026-12-10", "customer")).toEqual({
      stamp: { day: "2026-12-10", flags: "ac" },
      bumps: ["conv_active", "conv_ai"],
    });
    const ah = advanceDayStamp(a.stamp!, "2026-12-10", "human");
    expect(advanceDayStamp(ah.stamp!, "2026-12-10", "customer")).toEqual({
      stamp: { day: "2026-12-10", flags: "ahc" },
      bumps: ["conv_active", "conv_ai", "conv_human", "conv_both"],
    });
  });
  it("a ordem das mensagens no dia não muda o total", () => {
    const roles = ["customer", "ai", "human"] as const;
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (const order of orders) {
      let stamp: { day: string; flags: string } | undefined;
      const counted: string[] = [];
      for (const i of order) {
        const next = advanceDayStamp(stamp, "2026-12-10", roles[i]);
        if (next.stamp) stamp = next.stamp;
        counted.push(...next.bumps);
      }
      expect(counted.sort(), order.join("")).toEqual(["conv_active", "conv_ai", "conv_both", "conv_human"]);
    }
  });
  it("dia novo zera os papéis; mensagem de dia anterior ao carimbo não mexe em nada", () => {
    const stamp = { day: "2026-12-10", flags: "cah" };
    expect(advanceDayStamp(stamp, "2026-12-11", "human")).toEqual({ stamp: { day: "2026-12-11", flags: "h" }, bumps: [] });
    expect(advanceDayStamp(stamp, "2026-12-09", "customer")).toEqual({ stamp: null, bumps: [] });
  });
});

describe("catálogo", () => {
  it("toda métrica tem rótulo e definição em português, e a família aponta para ela", () => {
    expect(METRIC_KEYS.length).toBeGreaterThanOrEqual(15);
    for (const key of METRIC_KEYS) {
      expect(METRICS[key].label.length, key).toBeGreaterThan(3);
      expect(METRICS[key].definition.length, key).toBeGreaterThan(10);
      expect(key, "chave vira parte do índice").toMatch(/^[a-z_]+$/);
    }
    const inFamilies = Object.values(FAMILY_METRICS).flat();
    expect(new Set(inFamilies).size).toBe(inFamilies.length);
    expect(inFamilies.sort()).toEqual(METRIC_KEYS.filter((k) => METRICS[k].family !== null).sort());
    expect(isMetricKey("messages_in")).toBe(true);
    expect(isMetricKey("toString")).toBe(false);
    expect(isMetricKey("ai_cost")).toBe(false);
  });
  it("faixas do tempo de resposta: limite superior exclusivo", () => {
    expect(replyTimeBucket(0)).toBe("lt1m");
    expect(replyTimeBucket(59_999)).toBe("lt1m");
    expect(replyTimeBucket(60_000)).toBe("lt5m");
    expect(replyTimeBucket(3 * 3_600_000)).toBe("lt4h");
    expect(replyTimeBucket(30 * 3_600_000)).toBe("gte24h");
    expect(replyTimeDim("human", 2 * 60_000)).toBe("human:lt5m");
    expect(REPLY_TIME_BUCKETS.map((b) => b.maxMs)).toEqual([...REPLY_TIME_BUCKETS.map((b) => b.maxMs)].sort((a, b) => a - b));
  });
  it("dimensão de origem do lead", () => {
    expect(leadSourceDim(undefined)).toBe("none");
    expect(leadSourceDim("abc")).toBe("src:abc");
  });
});

describe("espera herdada do dia anterior (recontagem)", () => {
  const msg = (direction: "inbound" | "outbound" | "internal", createdAt: number, senderType = "contact", metadata?: Record<string, unknown>) => ({
    direction,
    senderType: senderType as "contact" | "human" | "ai",
    isInternal: direction === "internal",
    metadata,
    createdAt,
  });
  it("começo da sequência final de mensagens do cliente; automática e nota interna não encerram", () => {
    expect(
      awaitingFromHistory([
        msg("outbound", 50, "human", { autoReply: true }),
        msg("inbound", 40),
        msg("internal", 35, "human"),
        msg("inbound", 30),
        msg("outbound", 20, "ai"),
        msg("inbound", 10),
      ])
    ).toBe(30);
  });
  it("última fala foi resposta = ninguém esperando", () => {
    expect(awaitingFromHistory([msg("outbound", 20, "human"), msg("inbound", 10)])).toBeUndefined();
    expect(awaitingFromHistory([])).toBeUndefined();
  });
});
