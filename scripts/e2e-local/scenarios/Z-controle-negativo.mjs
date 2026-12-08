// Z. Controle negativo do proprio harness: o runtime real RECUSA estes tres casos e o runner os classifica como
//    "erro de runtime" (padroes em lib.mjs). Se este cenario falhar, os PASS dos outros nao provam o que dizem.
export default {
  id: "Z",
  title: "Controle negativo: o runtime recusa args invalidos, returns com campo extra e 2 paginacoes",
  async run(t) {
    const before = t.runtimeErrors.length;
    t.refused("scheduling:listAgendaDay", { organizationId: "nao-e-id", localDate: 5 }, {}, /ArgumentValidationError|Validator error/i);
    t.refused("e2eLocalSeed:negExtraReturnField", {}, {}, /ReturnsValidationError|Validator error/i);
    t.refused("e2eLocalSeed:negDoublePaginate", {}, {}, /paginat/i);
    t.expect(t.runtimeErrors.length - before >= 2, `runner classificou os erros de runtime (${t.runtimeErrors.length - before} de 3)`);
    // Estes sao esperados: nao contam como achado.
    t.runtimeErrors.length = before;
  },
};
