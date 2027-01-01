// Words that tell a to-do from a plan with a day of its own, shared by the
// clauses of a sentence (suggest_card.ts) and their kind (suggestions.ts).

// Appointments and occasions, which are events on their day even without a
// time.
export const OCCASION = /\b(?:appts?|appointments?|dentist|doctors?|dr|gp|vet|physio|therapy|therapist|haircut|class|classes|lecture|seminar|lesson|tutorial|flight|exam|exams|midterm|quiz|party|bday|birthday|wedding|funeral|housewarming|reservation|dinner|concert|gig|conf|conference|hackathon|offsite|retreat|interview|gym|yoga|rehearsal|standup|stand-up|webinar|visit|visiting|trip|holiday|vacation)\b/i;

export const INTENT = /\b(?:needs?\s+(?:to|2)|gotta|have\s+(?:to|2)|has\s+to|must|should|dont\s+forget|do\s+not\s+forget|remember\s+to|pls|plz|please|todo|tbd|asap|due)\b/;
// "you must be joking", "should have called", "i have to say".
export const NOT_INTENT = /\b(?:must|should|have\s+to|has\s+to)\s+(?:be|have|say|admit|agree)\b/;
export const ERRAND = new Set(["call", "ring", "phone", "email", "text", "msg", "message", "ping", "contact", "pay", "buy", "pick", "book", "order", "send", "post", "mail", "finish", "submit", "renew", "cancel", "fix", "return", "schedule", "reschedule", "write", "reply", "check", "review", "clean", "sign", "file", "print", "ask", "tell", "remind", "follow", "f/u", "fu", "prep", "prepare", "update", "upload", "bring", "collect", "drop", "apply", "register", "ship", "deploy", "chase", "confirm", "invite", "organise", "organize", "research", "read"]);

const PLAN = `(?:${OCCASION.source}|\\b(?:breakfast|brunch|lunch|coffee|drinks|meeting|mtg|catch-?up)\\b)`;
export const PLAN_WORD = new RegExp(PLAN, "i");
// "dinner with Theo" and "gym", not "dinner stuff" or "gym and yoga".
const PLAN_FIRST = new RegExp(`^(?:(?:the|an?|my|our)\\s+)?${PLAN}(?:\\s+${PLAN})*(?:\\s*$|\\s+(?:with|w|at|@|in|on|from|by|to)(?!\\p{L}))`, "iu");

// Whether `day`, after the words `before`, is a deadline: "by friday". A plan
// is on its day, so a deadline is a to-do's.
export const isDeadline = (before: string, day: string) => /^(?:by|b4|before|due|until|till)\b/i.test(day) || /(?:^|\s)(?:by|b4|before|due|until|till)(?:\s+(?:the\s+)?(?:start|beginning|middle|end)\s+of)?(?:\s+(?:the|this|next))?\s*$/i.test(before);

// Whether the words before a day, or after one that comes first, start with
// an occasion, a meal or a meeting.
export const opensPlan = (before: string, after = "") => PLAN_FIRST.test((/[\p{L}\p{N}]/u.test(before) ? before : after).replace(/^[\s,;:]+/, ""));
