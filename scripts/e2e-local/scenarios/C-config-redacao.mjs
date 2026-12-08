import { localAt, localDateOf } from "../lib.mjs";

// C. getConfig como view_own (sem preco/motivo/autor) e como manage; updateSettings com ai.maxAiBookingsPerOrgPerDay.
export default {
  id: "C",
  title: "getConfig view_own x manage (redacao) e updateSettings (teto diario da IA)",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const farDay = localDateOf(localAt(20, 12));
    // Fechamento de recurso por quem tem `edit` (grava motivo e autor).
    t.call(
      "schedulingExceptions:setResourceClosure",
      { organizationId: org, resourceId: s.roomB, fromLocalDate: farDay, reasonCode: "maintenance", reason: "Motivo secreto da manutencao" },
      { as: s.edit },
    );
    const today = localDateOf(Date.now());
    const own = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: today }, { as: s.viewOwn });
    const mgr = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: today }, { as: s.admin });
    t.expect(own && own.enabled && mgr && mgr.enabled, "getConfig responde nos dois niveis");
    t.eq([own.canManage, mgr.canManage], [false, true], "canManage view_own=false, admin=true");

    t.eq(mgr.services[0].priceCents, 15000, "manage ve o preco");
    t.expect(own.services.length === 1 && !("priceCents" in own.services[0]), "view_own NAO ve preco");
    const mClosure = mgr.closures.find((c) => c.localDate === farDay);
    const oClosure = own.closures.find((c) => c.localDate === farDay);
    t.expect(mClosure && mClosure.reason === "Motivo secreto da manutencao" && mClosure.createdBy, "manage ve motivo e autor do fechamento");
    t.expect(oClosure && !("reason" in oClosure) && !("createdBy" in oClosure), "view_own NAO ve motivo nem autor do fechamento");
    t.expect(!JSON.stringify(own).includes("Motivo secreto"), "motivo nao vaza em lugar nenhum da resposta view_own");

    // updateSettings: so manage; grava o teto diario da IA.
    t.refused("schedulingConfig:updateSettings", { organizationId: org, patch: { ai: { maxAiBookingsPerOrgPerDay: 7 } } }, { as: s.edit });
    t.call("schedulingConfig:updateSettings", { organizationId: org, patch: { ai: { maxAiBookingsPerOrgPerDay: 7 } } }, { as: s.admin });
    const after = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: today }, { as: s.admin });
    t.eq(after.settings.ai.maxAiBookingsPerOrgPerDay, 7, "teto diario gravado e lido");
    // Valores absurdos: recusados ou limitados (nunca NaN/negativo gravado).
    const bad = t.try("schedulingConfig:updateSettings", { organizationId: org, patch: { ai: { maxAiBookingsPerOrgPerDay: -5 } } }, { as: s.admin });
    const after2 = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: today }, { as: s.admin });
    t.expect(after2.settings.ai.maxAiBookingsPerOrgPerDay >= 0, "teto nunca fica negativo");
    t.note(`teto -5: ${bad.ok ? "aceito e limitado a " + after2.settings.ai.maxAiBookingsPerOrgPerDay : "recusado"}`);
  },
};
