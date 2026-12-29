/** Notificaciones en español neutro de América Latina (tratamiento "tú"). Tipado contra `ptBR`. */
import type { NotificationDictionary } from "./ptBR";

export const es: NotificationDictionary = {
  intl: "es",
  pii: { email: "[correo]", phone: "[teléfono]" },
  fallback: {
    someone: "Alguien",
    task: "Tarea",
    aTask: "una tarea",
    contact: "Contacto",
    ai: "La IA",
    group: "Grupo",
    groupLower: "grupo",
    aGroup: "un grupo",
    unnamed: "sin nombre",
    aMember: "Un miembro",
    sector: "el departamento",
    number: "Número",
    page: "Página",
    aResource: "Un recurso",
    service: "Atención",
    theTime: "el horario",
    prevTime: "el horario anterior",
    newPlan: "nuevo",
    funnelOf: "del embudo",
  },
  when: {
    today: (time) => `a las ${time}`,
    tomorrow: (time) => `mañana a las ${time}`,
    yesterday: (time) => `ayer a las ${time}`,
    onDate: (date, time) => `el ${date} a las ${time}`,
  },
  slot: {
    weekdays: ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"],
    date: (weekday, day, month, year) => `${weekday}, ${day}/${month}/${year}`,
    at: (date, time) => `${date} a las ${time}`,
    today: "hoy",
    tomorrow: "mañana",
    party: (label, people) => `${label} (grupo de ${people} personas)`,
  },
  media: {
    photo: "Foto",
    photoWith: (text) => `Foto: ${text}`,
    audio: "Audio",
    audioWith: (transcript) => `Audio: ${transcript}`,
    file: "Archivo",
    translatedFrom: (text, language) => `${text} (traducido del ${language})`,
  },
  task_assigned: {
    titleBy: (actor) => `${actor} te asignó una tarea`,
    titleNew: "Nueva tarea para ti",
    due: (when) => ` · vence ${when}`,
  },
  task_comment_mention: {
    title: (actor, task) => `${actor} te mencionó en ${task}`,
  },
  task_due_soon: {
    snoozed: (task) => `Recordatorio: ${task}`,
    dueNow: (task) => `${task} vence ahora`,
    due: (task, when) => `${task} vence ${when}`,
    soon: (task) => `${task} vence pronto`,
    body: "Recordatorio de la tarea",
  },
  task_overdue: {
    title: (task) => `Tarea atrasada: ${task}`,
    body: (when) => `Venció ${when}`,
  },
  handoff_requested: {
    title: (who, contact) => `${who} pidió ayuda: ${contact}`,
  },
  handoff_resolved: {
    accepted: (actor, contact) => `${actor} tomó la conversación con ${contact}`,
    rejected: (actor, contact) => `${actor} devolvió a la IA la conversación con ${contact}`,
  },
  ai_draft_pending: {
    inGroup: (group) => `el grupo ${group}`,
    one: (where) => `La IA sugirió una respuesta para ${where}`,
    many: (n, where) => `La IA sugirió ${n} respuestas para ${where}`,
    body: "Respuesta sugerida pendiente de tu revisión",
  },
  campaign_completed: {
    title: (name) => `Campaña ${name} finalizada`,
    body: (sent, failed, replied) =>
      `${sent} ${sent === 1 ? "enviado" : "enviados"} · ${failed} ${failed === 1 ? "fallo" : "fallos"} · ${replied} ${replied === 1 ? "respuesta" : "respuestas"}`,
  },
  campaign_paused: {
    title: (name) => `Campaña ${name} pausada por seguridad`,
  },
  group_joined: {
    title: (name) => `Entró al grupo ${name}`,
    body: "Activa Seguir para que los mensajes de este grupo aparezcan en Conversaciones.",
  },
  group_mention: {
    keyword: (keyword, group, countSuffix) => `${keyword} en el grupo ${group}${countSuffix}`,
    one: (group) => `Te mencionaron en el grupo ${group}`,
    many: (n, group) => `${n} menciones tuyas en el grupo ${group}`,
  },
  group_post_pending: {
    title: (post) => `Aprobar publicación ${post}`,
  },
  group_post_failed: {
    paused: (post) => `La publicación ${post} fue pausada`,
    not_sent: (post) => `La publicación ${post} no se envió`,
    ai_failed: (post) => `La IA no pudo escribir la publicación ${post}`,
    noneReceived: "Ningún grupo recibió el mensaje",
  },
  group_opportunity: {
    label: (tipo) =>
      tipo === "orcamento"
        ? "Solicitud de presupuesto"
        : tipo === "compra"
          ? "Intención de compra"
          : tipo === "duvida"
            ? "Duda sobre un producto"
            : tipo === "reclamacao"
              ? "Reclamo"
              : "Oportunidad",
    title: (label, group) => `${label} en el grupo ${group}`,
  },
  group_digest: {
    title: (group) => `Resumen del día: ${group}`,
  },
  ai_followup_needs_human: {
    titleNamed: (contact) => `La IA no pudo hacer el seguimiento: ${contact}`,
    title: "La IA no pudo hacer el seguimiento",
    askedTeamNamed: (contact) => `La IA pidió ayuda al equipo en el seguimiento: ${contact}`,
    askedTeam: "La IA pidió ayuda al equipo en el seguimiento",
  },
  conversation_transferred: {
    assign: (actor, contact) => `${actor} te asignó la conversación con ${contact}`,
    toDepartment: (actor, contact, department) => `${actor} transfirió la conversación con ${contact} a ${department}`,
    toYou: (actor, contact) => `${actor} te transfirió la conversación con ${contact}`,
  },
  conversation_returned_to_ai: {
    title: (contact) => `La IA volvió a atender a ${contact}`,
    body: (hours) => `El cliente estuvo ${hours} h sin respuesta y la conversación ya no está a tu nombre`,
  },
  channel_session_lost: {
    whatsapp: (name) => `WhatsApp ${name} perdió la conexión`,
    pageLabel: (label) => (/^página\b/i.test(label) ? label : `Página ${label}`),
    revoked: (page) => `Se quitó la autorización de ${page}`,
    reauth: (page) => `${page} necesita reconectarse`,
    reconnect: (label) => `Reconecta ${label} para mantener el acceso`,
    reconnectBody: "Reconecta la cuenta para mantener el acceso a los mensajes.",
  },
  ai_spend_warning: {
    title: (pct) => `Gasto de IA al ${pct}% del tope del mes`,
    body: (cost, cap, month) => `Gasto aproximado ${cost} de ${cap} en ${month}.`,
  },
  ai_spend_reached: {
    blockTitle: "Tope de gasto de IA alcanzado: la IA solo sugiere respuestas",
    blockBody: (cost, cap) =>
      `Gasto aproximado ${cost} de ${cap}. Los demás recursos de IA quedan suspendidos hasta el próximo mes.`,
    title: "Tope de gasto de IA alcanzado",
    body: (cost, cap) => `Gasto aproximado ${cost} de ${cap}. La IA sigue funcionando.`,
  },
  new_message: {
    one: (contact) => `Mensaje nuevo de ${contact}`,
    many: (n, contact) => `${n} mensajes nuevos de ${contact}`,
  },
  plan_usage_warning: {
    meterAi: "Atenciones con IA",
    meterCampaign: "Envíos de campaña",
    title: (meter, pct) => `${meter} al ${pct}% de la cuota del mes`,
    body: (month, pct) => `En ${month} ya usaste el ${pct}% de la cuota del plan. Por ahora no cambia nada.`,
  },
  plan_usage_reached: {
    aiTitle: "Cuota de atenciones con IA del mes alcanzada",
    aiBodyOverage: "Los próximos contactos nuevos usan crédito o excedente, dentro del tope que definiste.",
    aiBodyNoOverage:
      "Los próximos contactos nuevos reciben un borrador para que el equipo lo envíe. Activa el excedente en Configuración → Uso y facturación.",
    campaignTitle: "Cuota de envíos de campaña del mes alcanzada",
    campaignBody: "Las campañas se pausan solas un poco por encima de la cuota y se reanudan el próximo mes.",
  },
  plan_overage_cap_reached: {
    title: "Tope del excedente alcanzado",
    body: (cap) =>
      `Se agotó el tope de ${cap} de excedente del mes: los contactos nuevos reciben un borrador para que el equipo lo envíe.`,
  },
  trial_ending: {
    title: (daysLeft) => (daysLeft <= 1 ? "Tu prueba termina mañana" : `Tu prueba termina en ${daysLeft} días`),
    cardPendingBody: (endsAt) =>
      `El cobro en la tarjeta aún no se completó. Tu prueba termina el ${endsAt}; revisa la tarjeta en Configuración › Uso y facturación.`,
    body: (endsAt) =>
      `La prueba gratis termina el ${endsAt}. Después, la cuenta queda en modo solo lectura hasta que contrates un plan.`,
  },
  plan_read_only: {
    trialEndedTitle: "Tu prueba terminó: cuenta en modo solo lectura",
    trialEndedBody: (endsAt) =>
      `${endsAt ? `La prueba terminó el ${endsAt}. ` : ""}La IA y los envíos están pausados; sigues viendo y exportando tus datos. Contrata un plan para volver.`,
    title: "Cuenta en modo solo lectura",
    body: "La IA y los envíos están pausados. Sigues viendo tus datos y puedes exportarlos. Contrata un plan para volver.",
  },
  plan_payment_overdue: {
    cardTitle: "No pudimos cobrar tu tarjeta",
    charge: (amount) => `El cobro${amount ? ` de ${amount}` : ""} fue rechazado por el banco.`,
    cardUntil: (charge, until) =>
      `${charge} Tu cuenta funciona hasta el ${until} y después queda en modo solo lectura. Para registrar otra tarjeta, suscríbete de nuevo en Configuración › Uso y facturación.`,
    cardOngoing: (charge) =>
      `${charge} Tu cuenta sigue funcionando. Para cambiar la tarjeta, ve a Configuración › Uso y facturación.`,
    title: "Pago atrasado",
    body: (dueDate) =>
      `${dueDate ? `La factura con vencimiento el ${dueDate} no fue pagada. ` : "Hay una factura vencida. "}La cuenta sigue funcionando, pero puede pasar a modo solo lectura si el atraso continúa. Regulariza desde el enlace de la factura en Configuración › Uso y facturación.`,
  },
  plan_payment_received: {
    cardTitle: "Tarjeta registrada: cobro automático activo",
    cardBody: (amount, plan) =>
      `Recibimos ${amount ?? "el pago"} en la tarjeta nueva${plan ? ` del plan ${plan}` : ""}. La forma de pago anterior se cerró; los próximos cobros se harán solos en la tarjeta.`,
    title: "Pago confirmado",
    body: (amount, plan) =>
      `Recibimos ${amount ?? "el pago"}${plan ? ` del plan ${plan}` : ""}. El recibo y la factura están en Configuración › Uso y facturación.`,
  },
  plan_charge_upcoming: {
    title: "Cobro en camino",
    onDate: (dueDate) => `el ${dueDate}`,
    soon: "pronto",
    nextCharge: "el próximo cobro",
    cardBody: (when, what) => `Tu suscripción se renueva ${when}: ${what}, en la tarjeta registrada.`,
    invoiceBody: (when, what, plan) =>
      `Tu suscripción se renueva ${when}: ${what}${plan ? ` (plan ${plan})` : ""}. La factura está en Configuración › Uso y facturación.`,
  },
  plan_changed: {
    title: "Plan cambiado",
    body: (plan) => `Tu cuenta ahora está en el plan ${plan}.`,
  },
  plan_change_scheduled: {
    title: "Cambio de plan programado",
    body: (plan, effectiveAt) =>
      `Tu plan cambia a ${plan} el ${effectiveAt}, al final del ciclo actual. Hasta entonces, todo sigue igual.`,
  },
  plan_cancel_scheduled: {
    title: "Cancelación programada",
    body: (endsAt) =>
      `Tu suscripción termina el ${endsAt}. Hasta entonces usas todo con normalidad; después la cuenta queda en modo solo lectura, con exportación habilitada. Puedes reactivarla antes.`,
  },
  plan_canceled: {
    title: "Suscripción cancelada",
    body: "La cuenta está en modo solo lectura: sigues viendo y exportando tus datos. Para volver, suscríbete a un plan en Configuración › Uso y facturación.",
  },
  plan_refunded: {
    duplicateTitle: "Cobro duplicado reembolsado",
    duplicateBody: (amount) =>
      `Reembolsamos ${amount ?? "el monto"}: era un cobro de la suscripción anterior, pagado después del cambio de plan. Vuelve por el mismo medio de pago en unos días.`,
    title: "Reembolso solicitado",
    body: (amount) =>
      `Devolvimos ${amount ?? "el monto pagado"}; vuelve por el mismo medio de pago en unos días. La cuenta quedó en modo solo lectura y aún puedes exportar tus datos.`,
  },
  appointment_no_outcome: {
    capped: (n) => `Más de ${n} citas de ayer aún sin resultado`,
    one: "1 cita de ayer aún sin resultado",
    many: (n) => `${n} citas de ayer aún sin resultado`,
    body: "Márcalas como completadas, ausentes o canceladas para mantener la agenda al día.",
  },
  appointment_pending_approval: {
    expiredBody: "El espacio se liberó en la Agenda. Revisa la cola de pendientes: rechaza la solicitud o vuelve a reservar el horario para el cliente.",
    expiredOwnTitle: "Tus solicitudes de horario vencieron sin respuesta",
    receiptTitle: (firstName) => (firstName ? `${firstName} envió un comprobante para revisar` : "Llegó un comprobante para revisar"),
    receiptBody: (label) => `${label ? `${label}. ` : ""}El lugar no se liberará por el plazo. Revisa el archivo en la conversación y aprueba o rechaza la solicitud.`,
    receiptLateTitle: (firstName) => (firstName ? `${firstName} envió el comprobante después del plazo` : "El comprobante llegó después del plazo"),
    receiptLateBody: (label) => `${label ? `${label}. ` : ""}El lugar ya se había liberado. Responde al cliente y vuelve a reservar el horario.`,
    expiredOne: "1 solicitud de horario venció sin respuesta",
    expiredMany: (n) => `${n} solicitudes de horario vencieron sin respuesta`,
    dailyCapTitle: (n) => `La IA alcanzó el tope de ${n} ${n === 1 ? "reserva" : "reservas"} de hoy`,
    dailyCapBody: (label) =>
      `${label ? `${label}. ` : ""}Hasta mañana, los horarios que reserve quedan a la espera de tu aprobación en la cola de pendientes de la Agenda.`,
    titleNamed: (firstName) => `La IA reservó un horario para ${firstName} y te espera`,
    title: "La IA reservó un horario y te espera",
    body: (label) =>
      label
        ? `${label}. Aprueba, elige otro horario o rechaza en la cola de pendientes de la Agenda.`
        : "Aprueba, elige otro horario o rechaza en la cola de pendientes de la Agenda.",
  },
  appointment_ai_booked: {
    rescheduledTitle: "La IA reprogramó un horario a pedido del cliente",
    rescheduledBody: (from, label) =>
      `${from ? `De ${from} ` : ""}${label ? `${from ? "a" : "A"} ${label}. ` : ""}Ya está en la Agenda. Si no debía cambiarse, abre el horario en la Agenda.`,
    cancelledTitle: "La IA canceló un horario a pedido del cliente",
    cancelledBody: (label) =>
      `${label ? `${label}. ` : ""}El cliente confirmó la cancelación en la conversación y el horario se liberó en la Agenda.`,
    withdrawnTitle: "El cliente desistió de una solicitud de horario",
    withdrawnBody: (label) =>
      `${label ? `${label}. ` : ""}El cliente lo confirmó en la conversación y la solicitud salió de la cola de pendientes.`,
    bookedTitle: "La IA reservó un horario por su cuenta",
    bookedBody: (label) =>
      `${label ? `${label}. ` : ""}Ya está en la Agenda. Si no debía reservarse, abre el horario para reprogramar o cancelar.`,
  },
  appointment_changed_by_other: {
    group: (people) => `Grupo de ${people} personas. `,
    booked: {
      title: (who, what, when) => `${who} reservó: ${what}, ${when}`,
      body: (group) => `${group}Ya está en tu agenda.`,
    },
    rescheduled: {
      title: (who, what, from, when) => `${who} reprogramó: ${what}, de ${from} a ${when}`,
      body: "Revisa el nuevo horario en la Agenda.",
    },
    moved_in: {
      title: (who, what, when) => `${who} pasó a tu agenda: ${what}, ${when}`,
      body: "El horario era de otro profesional.",
    },
    moved_out: {
      title: (who, what, from) => `${who} sacó de tu agenda: ${what}, ${from}`,
      body: "El horario pasó a otro profesional.",
    },
    cancelled: {
      title: (who, what, when) => `${who} canceló: ${what}, ${when}`,
      body: (group) => `${group}El horario salió de tu agenda.`,
    },
    undone: {
      title: (who, what, when) => `${who} deshizo la reserva: ${what}, ${when}`,
      body: (group) => `${group}El horario salió de tu agenda.`,
    },
    reinstated: {
      title: (who, what, when) => `${who} deshizo la cancelación: ${what}, ${when}`,
      body: "El horario volvió a tu agenda.",
    },
    unapproved: {
      title: (who, what, when) => `${who} deshizo la aprobación: ${what}, ${when}`,
      body: "El horario salió de tu agenda y volvió a quedar a la espera del equipo.",
    },
    restored: {
      title: (who, what, when) => `${who} deshizo la reprogramación: ${what}, volvió a ${when}`,
      body: "El horario anterior volvió a tu agenda.",
    },
  },
  appointment_created: {
    approvedTitle: (who, when) => `Aprobé la solicitud de ${who} para ${when} a partir de una confirmación en WhatsApp`,
    title: (who, when) => `Reservé a ${who} para ${when} a partir de una confirmación en WhatsApp`,
    tail: "Si no era eso, abre el horario en la Agenda y toca Deshacer.",
    conflictBody: (tail) => `El horario ya estaba ocupado: pasó a la cola de conflictos de la Agenda. ${tail}`,
  },
  appointment_suggestion: {
    remarcou: {
      title: (who) => `Parece que reprogramaste a ${who}`,
      body: (when) => `${when ? `Nuevo horario: ${when}. ` : ""}Abre Pendientes para aplicarlo en la Agenda.`,
    },
    cancelou: {
      title: (who) => `Parece que cancelaste a ${who}`,
      body: "Abre Pendientes para cancelar también en la Agenda.",
    },
    aprovar: {
      title: (who) => `Parece que confirmaste la solicitud de ${who}`,
      body: (when) => `${when ? `Solicitud de ${when}. ` : ""}Abre Pendientes para aprobar.`,
    },
    substituir: {
      title: (who) => `${who} ya tiene una solicitud: ¿reemplazar?`,
      body: (from, when) =>
        `${from !== undefined ? `Solicitud de ${from}` : "Solicitud en otro horario"}${when ? `; confirmaste ${when}` : ""}. Abre Pendientes para cambiarla.`,
    },
    correcao: {
      title: (who) => `Parece que corregiste el horario de ${who}`,
      body: (when) => `${when ? `Nuevo horario: ${when}. ` : ""}Abre Pendientes para aplicarlo.`,
    },
    confirmou: {
      title: "Parece una confirmación de horario",
      bodyWhen: (who, when) => `¿Reservar a ${who} ${when}? Abre Pendientes para reservar.`,
      body: (who) => `¿Reservar a ${who}? Abre Pendientes para elegir día y hora.`,
    },
  },
  webhook_auto_disabled: {
    title: (name: string) => `Webhook ${name} desactivado por fallos seguidos`,
    noName: "sin nombre",
    body: "Revisa la dirección en Configuración → Webhooks y vuelve a activarlo.",
  },
  approval_requested: {
    agent: "Un agente",
    campaign: (who: string, name: string) => `${who} pide aprobación para lanzar la campaña${name}`,
    groupPost: (who: string, name: string) => `${who} pide aprobación para activar la publicación${name}`,
    optOut: (who: string) => `${who} pide aprobación para quitar una baja (opt-out)`,
    custom: (who: string) => `${who} pide una decisión tuya`,
  },
  support_reply: {
    resolved: (ref) => `Ticket ${ref} marcado como resuelto`,
    one: (ref) => `Soporte respondió el ticket ${ref}`,
    many: (ref, n) => `Soporte respondió el ticket ${ref} (${n} mensajes)`,
  },
  catalog_flag: {
    title: (actor: string, item: string) => `${actor} señaló ${item}`,
    item: "un ítem",
    reasons: {
      price: "Revisar el precio",
      availability: "Revisar la disponibilidad",
      photo: "Revisar la foto",
      info: "Revisar la información",
      other: "Revisar el ítem",
    },
  },
  private_contact_removed: {
    title: (actor) => `${actor} sacó del CRM un contacto con negocio abierto`,
    stage: (stage) => `Etapa ${stage}`,
  },
  lead_assigned: {
    by: (actor, lead) => `${actor} te asignó el lead ${lead}`,
    title: (lead) => `Lead ${lead} asignado a ti`,
  },
  appointment_conflict: {
    closed: (what, dateLabel) => `${what} cerró${dateLabel ? ` el ${dateLabel}` : ""}`,
    capacity: (what) => `${what} pasó a admitir menos personas al mismo tiempo`,
    removed: (what) => `${what} salió de la agenda`,
    problemTitle: "El cierre no se completó por entero",
    problemBody: (cause, count) =>
      `${cause}, pero el tratamiento de las citas se detuvo antes del final (${count} ya pasaron a la cola de pendientes). Revisa la Agenda y, si es necesario, repite el cierre.`,
    one: "1 cita necesita un nuevo lugar",
    many: (n) => `${n} citas necesitan un nuevo lugar`,
    body: (cause) =>
      `${cause}. No se canceló nada ni se avisó al cliente: elige otro recurso u horario en la cola de pendientes de la Agenda.`,
  },
  push: {
    actionTake: "Tomar",
    actionOpen: "Abrir",
    lang: "es",
  },
};
