/** Notifications in American English, sentence case. Typed against `ptBR`. */
import type { NotificationDictionary } from "./ptBR";

export const en: NotificationDictionary = {
  intl: "en-US",
  pii: { email: "[email]", phone: "[phone]" },
  fallback: {
    someone: "Someone",
    task: "Task",
    aTask: "a task",
    contact: "Contact",
    ai: "The AI",
    group: "Group",
    groupLower: "group",
    aGroup: "a group",
    unnamed: "unnamed",
    aMember: "A member",
    sector: "the department",
    number: "Number",
    page: "Page",
    aResource: "A resource",
    service: "Appointment",
    theTime: "the time",
    prevTime: "the previous time",
    newPlan: "new",
    funnelOf: "of the pipeline",
  },
  when: {
    today: (time) => `at ${time}`,
    tomorrow: (time) => `tomorrow at ${time}`,
    yesterday: (time) => `yesterday at ${time}`,
    onDate: (date, time) => `on ${date} at ${time}`,
  },
  slot: {
    weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    date: (weekday, day, month, year) => `${weekday}, ${month}/${day}/${year}`,
    at: (date, time) => `${date} at ${time}`,
    today: "today",
    tomorrow: "tomorrow",
    party: (label, people) => `${label} (group of ${people} people)`,
  },
  media: {
    photo: "Photo",
    photoWith: (text) => `Photo: ${text}`,
    audio: "Audio",
    audioWith: (transcript) => `Audio: ${transcript}`,
    file: "File",
    translatedFrom: (text, language) => `${text} (translated from ${language})`,
  },
  task_assigned: {
    titleBy: (actor) => `${actor} assigned you a task`,
    titleNew: "New task for you",
    due: (when) => ` · due ${when}`,
  },
  task_comment_mention: {
    title: (actor, task) => `${actor} mentioned you in ${task}`,
  },
  task_due_soon: {
    snoozed: (task) => `Reminder: ${task}`,
    dueNow: (task) => `${task} is due now`,
    due: (task, when) => `${task} is due ${when}`,
    soon: (task) => `${task} is due soon`,
    body: "Task reminder",
  },
  task_overdue: {
    title: (task) => `Overdue task: ${task}`,
    body: (when) => `Was due ${when}`,
  },
  handoff_requested: {
    title: (who, contact) => `${who} asked for help: ${contact}`,
  },
  handoff_resolved: {
    accepted: (actor, contact) => `${actor} took over the conversation with ${contact}`,
    rejected: (actor, contact) => `${actor} handed the conversation with ${contact} back to the AI`,
  },
  ai_draft_pending: {
    inGroup: (group) => `the group ${group}`,
    one: (where) => `The AI suggested a reply for ${where}`,
    many: (n, where) => `The AI suggested ${n} replies for ${where}`,
    body: "Suggested reply waiting for your review",
  },
  campaign_completed: {
    title: (name) => `Campaign ${name} completed`,
    body: (sent, failed, replied) =>
      `${sent} sent · ${failed} ${failed === 1 ? "failure" : "failures"} · ${replied} ${replied === 1 ? "reply" : "replies"}`,
  },
  campaign_paused: {
    title: (name) => `Campaign ${name} paused for safety`,
  },
  group_joined: {
    title: (name) => `Joined the group ${name}`,
    body: "Turn on Follow so messages from this group show up in Conversations.",
  },
  group_mention: {
    keyword: (keyword, group, countSuffix) => `${keyword} in the group ${group}${countSuffix}`,
    one: (group) => `You were mentioned in the group ${group}`,
    many: (n, group) => `${n} mentions of you in the group ${group}`,
  },
  group_post_pending: {
    title: (post) => `Approve post ${post}`,
  },
  group_post_failed: {
    paused: (post) => `Post ${post} was paused`,
    not_sent: (post) => `Post ${post} was not sent`,
    ai_failed: (post) => `The AI couldn't write the post ${post}`,
    noneReceived: "No group received the message",
  },
  group_opportunity: {
    label: (tipo) =>
      tipo === "orcamento"
        ? "Quote request"
        : tipo === "compra"
          ? "Purchase intent"
          : tipo === "duvida"
            ? "Product question"
            : tipo === "reclamacao"
              ? "Complaint"
              : "Opportunity",
    title: (label, group) => `${label} in the group ${group}`,
  },
  group_digest: {
    title: (group) => `Daily summary: ${group}`,
  },
  ai_followup_needs_human: {
    titleNamed: (contact) => `The AI couldn't complete the follow-up: ${contact}`,
    title: "The AI couldn't complete the follow-up",
    askedTeamNamed: (contact) => `The AI asked the team for help with the follow-up: ${contact}`,
    askedTeam: "The AI asked the team for help with the follow-up",
  },
  conversation_transferred: {
    assign: (actor, contact) => `${actor} assigned the conversation with ${contact} to you`,
    toDepartment: (actor, contact, department) => `${actor} transferred the conversation with ${contact} to ${department}`,
    toYou: (actor, contact) => `${actor} transferred the conversation with ${contact} to you`,
  },
  conversation_returned_to_ai: {
    title: (contact) => `The AI is answering ${contact} again`,
    body: (hours) => `No reply to the customer for ${hours} h, so the conversation left your name`,
  },
  channel_session_lost: {
    whatsapp: (name) => `WhatsApp ${name} lost its connection`,
    pageLabel: (label) => (/^page\b/i.test(label) ? label : `Page ${label}`),
    revoked: (page) => `Authorization for ${page} was removed`,
    reauth: (page) => `${page} needs to be reconnected`,
    reconnect: (label) => `Reconnect ${label} to keep access`,
    reconnectBody: "Reconnect the account to keep access to messages.",
  },
  ai_spend_warning: {
    title: (pct) => `AI spend at ${pct}% of the monthly cap`,
    body: (cost, cap, month) => `Approximate spend ${cost} of ${cap} in ${month}.`,
  },
  ai_spend_reached: {
    blockTitle: "AI spend cap reached: the AI only suggests replies",
    blockBody: (cost, cap) =>
      `Approximate spend ${cost} of ${cap}. Other AI features are suspended until next month.`,
    title: "AI spend cap reached",
    body: (cost, cap) => `Approximate spend ${cost} of ${cap}. The AI keeps working.`,
  },
  new_message: {
    one: (contact) => `New message from ${contact}`,
    many: (n, contact) => `${n} new messages from ${contact}`,
  },
  plan_usage_warning: {
    meterAi: "AI conversations",
    meterCampaign: "Campaign sends",
    title: (meter, pct) => `${meter} at ${pct}% of this month's allowance`,
    body: (month, pct) => `In ${month} you've used ${pct}% of your plan's allowance. Nothing changes for now.`,
  },
  plan_usage_reached: {
    aiTitle: "This month's AI conversations allowance reached",
    aiBodyOverage: "New contacts will use credit or overage, within the cap you set.",
    aiBodyNoOverage:
      "New contacts will get a draft for the team to send. Turn on overage in Settings → Usage and billing.",
    campaignTitle: "This month's campaign sends allowance reached",
    campaignBody: "Campaigns pause on their own a bit above the allowance and resume next month.",
  },
  plan_overage_cap_reached: {
    title: "Overage cap reached",
    body: (cap) => `The ${cap} overage cap for this month is used up: new contacts get a draft for the team to send.`,
  },
  trial_ending: {
    title: (daysLeft) => (daysLeft <= 1 ? "Your trial ends tomorrow" : `Your trial ends in ${daysLeft} days`),
    cardPendingBody: (endsAt) =>
      `The card charge hasn't gone through yet. Your trial ends on ${endsAt}; check your card in Settings › Usage and billing.`,
    body: (endsAt) =>
      `Your free trial ends on ${endsAt}. After that, the account becomes read-only until you subscribe to a plan.`,
  },
  plan_read_only: {
    trialEndedTitle: "Your trial ended: account is read-only",
    trialEndedBody: (endsAt) =>
      `${endsAt ? `The trial ended on ${endsAt}. ` : ""}The AI and sends are paused; you can still view and export your data. Subscribe to a plan to come back.`,
    title: "Account is read-only",
    body: "The AI and sends are paused. You can still view and export your data. Subscribe to a plan to come back.",
  },
  plan_payment_overdue: {
    cardTitle: "We couldn't charge your card",
    charge: (amount) => `The charge${amount ? ` of ${amount}` : ""} was declined by the bank.`,
    cardUntil: (charge, until) =>
      `${charge} Your account works until ${until} and then becomes read-only. To add another card, subscribe again in Settings › Usage and billing.`,
    cardOngoing: (charge) =>
      `${charge} Your account keeps working. To change the card, go to Settings › Usage and billing.`,
    title: "Payment overdue",
    body: (dueDate) =>
      `${dueDate ? `The invoice due on ${dueDate} hasn't been paid. ` : "There is an overdue invoice. "}The account keeps working, but it may become read-only if the delay continues. Pay using the invoice link in Settings › Usage and billing.`,
  },
  plan_payment_received: {
    cardTitle: "Card added: automatic billing is on",
    cardBody: (amount, plan) =>
      `We received ${amount ?? "the payment"} on the new card${plan ? ` for the ${plan} plan` : ""}. The previous payment method was closed; future charges go through on the card automatically.`,
    title: "Payment confirmed",
    body: (amount, plan) =>
      `We received ${amount ?? "the payment"}${plan ? ` for the ${plan} plan` : ""}. The receipt and invoice are in Settings › Usage and billing.`,
  },
  plan_charge_upcoming: {
    title: "Charge coming up",
    onDate: (dueDate) => `on ${dueDate}`,
    soon: "soon",
    nextCharge: "the next charge",
    cardBody: (when, what) => `Your subscription renews ${when}: ${what}, on the card on file.`,
    invoiceBody: (when, what, plan) =>
      `Your subscription renews ${when}: ${what}${plan ? ` (${plan} plan)` : ""}. The invoice is in Settings › Usage and billing.`,
  },
  plan_changed: {
    title: "Plan changed",
    body: (plan) => `Your account is now on the ${plan} plan.`,
  },
  plan_change_scheduled: {
    title: "Plan change scheduled",
    body: (plan, effectiveAt) =>
      `Your plan changes to ${plan} on ${effectiveAt}, at the end of the current cycle. Until then, everything stays as is.`,
  },
  plan_cancel_scheduled: {
    title: "Cancellation scheduled",
    body: (endsAt) =>
      `Your subscription ends on ${endsAt}. Until then you can use everything as usual; after that the account becomes read-only, with export available. You can reactivate before then.`,
  },
  plan_canceled: {
    title: "Subscription canceled",
    body: "The account is read-only: you can still view and export your data. To come back, subscribe to a plan in Settings › Usage and billing.",
  },
  plan_refunded: {
    duplicateTitle: "Duplicate charge refunded",
    duplicateBody: (amount) =>
      `We refunded ${amount ?? "the amount"}: it was a charge for the previous subscription, paid after the plan change. It returns through the same payment method in a few days.`,
    title: "Refund requested",
    body: (amount) =>
      `We refunded ${amount ?? "the amount paid"}; it returns through the same payment method in a few days. The account is now read-only and you can still export your data.`,
  },
  appointment_no_outcome: {
    capped: (n) => `More than ${n} appointments from yesterday still have no outcome`,
    one: "1 appointment from yesterday still has no outcome",
    many: (n) => `${n} appointments from yesterday still have no outcome`,
    body: "Mark them as completed, no-show or canceled to keep the calendar up to date.",
  },
  appointment_pending_approval: {
    expiredBody: "The slot was released in the Calendar. Check the pending queue: decline the request or book the time again for the customer.",
    expiredOwnTitle: "Your time requests expired without a response",
    receiptTitle: (firstName) => (firstName ? `${firstName} sent a receipt to check` : "A receipt arrived to check"),
    receiptBody: (label) => `${label ? `${label}. ` : ""}The slot won't be released by the deadline. Check the file in the conversation and approve or decline the request.`,
    receiptLateTitle: (firstName) => (firstName ? `${firstName} sent the receipt after the deadline` : "The receipt arrived after the deadline"),
    receiptLateBody: (label) => `${label ? `${label}. ` : ""}The slot had already been released. Reply to the customer and book the time again.`,
    expiredOne: "1 time request expired without a response",
    expiredMany: (n) => `${n} time requests expired without a response`,
    dailyCapTitle: (n) => `The AI reached today's cap of ${n} ${n === 1 ? "booking" : "bookings"}`,
    dailyCapBody: (label) =>
      `${label ? `${label}. ` : ""}Until tomorrow, the times it books wait for your approval in the Calendar's pending queue.`,
    titleNamed: (firstName) => `The AI held a time for ${firstName} and is waiting for you`,
    title: "The AI held a time and is waiting for you",
    body: (label) =>
      label
        ? `${label}. Approve, pick another time or decline in the Calendar's pending queue.`
        : "Approve, pick another time or decline in the Calendar's pending queue.",
  },
  appointment_ai_booked: {
    rescheduledTitle: "The AI rescheduled an appointment at the customer's request",
    rescheduledBody: (from, label) =>
      `${from ? `From ${from} ` : ""}${label ? `${from ? "to" : "To"} ${label}. ` : ""}It's already in the Calendar. If it shouldn't have changed, open the appointment in the Calendar.`,
    cancelledTitle: "The AI canceled an appointment at the customer's request",
    cancelledBody: (label) =>
      `${label ? `${label}. ` : ""}The customer confirmed the cancellation in the conversation and the time was released in the Calendar.`,
    withdrawnTitle: "The customer withdrew a time request",
    withdrawnBody: (label) =>
      `${label ? `${label}. ` : ""}The customer confirmed in the conversation and the request left the pending queue.`,
    bookedTitle: "The AI booked an appointment on its own",
    bookedBody: (label) =>
      `${label ? `${label}. ` : ""}It's already in the Calendar. If it shouldn't have been booked, open the appointment to reschedule or cancel.`,
  },
  appointment_changed_by_other: {
    group: (people) => `Group of ${people} people. `,
    booked: {
      title: (who, what, when) => `${who} booked: ${what}, ${when}`,
      body: (group) => `${group}It's already on your calendar.`,
    },
    rescheduled: {
      title: (who, what, from, when) => `${who} rescheduled: ${what}, from ${from} to ${when}`,
      body: "Check the new time in the Calendar.",
    },
    moved_in: {
      title: (who, what, when) => `${who} moved to your calendar: ${what}, ${when}`,
      body: "The time belonged to another professional.",
    },
    moved_out: {
      title: (who, what, from) => `${who} removed from your calendar: ${what}, ${from}`,
      body: "The time moved to another professional.",
    },
    cancelled: {
      title: (who, what, when) => `${who} canceled: ${what}, ${when}`,
      body: (group) => `${group}The time left your calendar.`,
    },
    undone: {
      title: (who, what, when) => `${who} undid the booking: ${what}, ${when}`,
      body: (group) => `${group}The time left your calendar.`,
    },
    reinstated: {
      title: (who, what, when) => `${who} undid the cancellation: ${what}, ${when}`,
      body: "The time is back on your calendar.",
    },
    unapproved: {
      title: (who, what, when) => `${who} undid the approval: ${what}, ${when}`,
      body: "The time left your calendar and is waiting for the team again.",
    },
    restored: {
      title: (who, what, when) => `${who} undid the reschedule: ${what}, back to ${when}`,
      body: "The previous time is back on your calendar.",
    },
  },
  appointment_created: {
    approvedTitle: (who, when) => `I approved ${who}'s request for ${when} based on a WhatsApp confirmation`,
    title: (who, when) => `I booked ${who} for ${when} based on a WhatsApp confirmation`,
    tail: "If that's not right, open the appointment in the Calendar and tap Undo.",
    conflictBody: (tail) => `The time was already taken: it went to the Calendar's conflict queue. ${tail}`,
  },
  appointment_suggestion: {
    remarcou: {
      title: (who) => `Looks like you rescheduled ${who}`,
      body: (when) => `${when ? `New time: ${when}. ` : ""}Open Pending to apply it in the Calendar.`,
    },
    cancelou: {
      title: (who) => `Looks like you canceled ${who}`,
      body: "Open Pending to cancel in the Calendar too.",
    },
    aprovar: {
      title: (who) => `Looks like you confirmed ${who}'s request`,
      body: (when) => `${when ? `Request for ${when}. ` : ""}Open Pending to approve.`,
    },
    substituir: {
      title: (who) => `${who} already has a request: replace it?`,
      body: (from, when) =>
        `${from !== undefined ? `Request for ${from}` : "Request at another time"}${when ? `; you confirmed ${when}` : ""}. Open Pending to swap it.`,
    },
    correcao: {
      title: (who) => `Looks like you corrected ${who}'s time`,
      body: (when) => `${when ? `New time: ${when}. ` : ""}Open Pending to apply it.`,
    },
    confirmou: {
      title: "Looks like a time confirmation",
      bodyWhen: (who, when) => `Book ${who} ${when}? Open Pending to book.`,
      body: (who) => `Book ${who}? Open Pending to pick a day and time.`,
    },
  },
  webhook_auto_disabled: {
    title: (name: string) => `Webhook ${name} turned off after repeated failures`,
    noName: "unnamed",
    body: "Check the address in Settings → Webhooks and turn it back on.",
  },
  approval_requested: {
    agent: "An agent",
    campaign: (who: string, name: string) => `${who} asks for approval to launch the campaign${name}`,
    groupPost: (who: string, name: string) => `${who} asks for approval to activate the post${name}`,
    optOut: (who: string) => `${who} asks for approval to remove an opt-out`,
    custom: (who: string) => `${who} asks for your decision`,
  },
  support_reply: {
    resolved: (ref) => `Ticket ${ref} marked as resolved`,
    one: (ref) => `Support replied to ticket ${ref}`,
    many: (ref, n) => `Support replied to ticket ${ref} (${n} messages)`,
  },
  catalog_flag: {
    title: (actor: string, item: string) => `${actor} flagged ${item}`,
    item: "an item",
    reasons: {
      price: "Check the price",
      availability: "Check the availability",
      photo: "Check the photo",
      info: "Check the details",
      other: "Check the item",
    },
  },
  private_contact_removed: {
    title: (actor) => `${actor} removed from the CRM a contact with an open deal`,
    stage: (stage) => `Stage ${stage}`,
  },
  lead_assigned: {
    by: (actor, lead) => `${actor} assigned you the lead ${lead}`,
    title: (lead) => `Lead ${lead} assigned to you`,
  },
  appointment_conflict: {
    closed: (what, dateLabel) => `${what} closed${dateLabel ? ` on ${dateLabel}` : ""}`,
    capacity: (what) => `${what} can now hold fewer people at the same time`,
    removed: (what) => `${what} was removed from the calendar`,
    problemTitle: "The closure didn't finish completely",
    problemBody: (cause, count) =>
      `${cause}, but the handling of appointments stopped before the end (${count} already went to the pending queue). Check the Calendar and, if needed, repeat the closure.`,
    one: "1 appointment needs a new place",
    many: (n) => `${n} appointments need a new place`,
    body: (cause) =>
      `${cause}. Nothing was canceled and the customer wasn't notified: pick another resource or time in the Calendar's pending queue.`,
  },
  push: {
    actionTake: "Take over",
    actionOpen: "Open",
    lang: "en",
  },
};
