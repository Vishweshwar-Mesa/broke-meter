/**
 * Help content: FAQs and "what Broke Meter can do". Plain data so the FAQ page, the features page and the header
 * search all read the same text. Only describe what the app really does.
 */
export type Faq = { id: string; q: string; a: string[]; tags: string };

export const FAQS: Faq[] = [
  {
    id: "private",
    q: "Who can see my data?",
    a: [
      "Only you. Every account's data is kept separate in the database, and someone with the app link sees nothing until they sign in to their own account.",
      "We don't sell or share data, and there are no ads or trackers. See Privacy for the details.",
    ],
    tags: "privacy secure safe others see share data protection",
  },
  {
    id: "email",
    q: "Does Broke Meter read my email or connect to my bank?",
    a: [
      "No. Broke Meter never asks for bank passwords, never connects to your bank and never reads your email.",
      "If you want automatic tracking, your own AI assistant (Instinct, Claude, ChatGPT, Gemini…) can read your bank alerts and fill your own Google Sheet; Broke Meter only reads that sheet.",
    ],
    tags: "email gmail bank password connect access otp",
  },
  {
    id: "get-data-in",
    q: "How do my expenses get into the app?",
    a: [
      "Pick any mix in Your data: upload your bank or card statement once a month (PDF, CSV or Excel; duplicates are skipped), add expenses by hand with the + button, connect your own Google Sheet, or let an assistant fill that sheet from your email.",
    ],
    tags: "import upload statement add manual sheet assistant start setup",
  },
  {
    id: "assistant",
    q: "How do I set up an assistant to track expenses for me?",
    a: [
      "Open Your data → Let an assistant fill it. It walks you through it: create the sheet, pick your assistant, then copy the ready-made prompts (setup, test run, daily schedule, update now).",
      "After it runs, tap Check my sheet. Broke Meter tells you which rows to fix and gives you a fix-it prompt to paste back.",
    ],
    tags: "instinct claude chatgpt gemini bot ai automatic prompt",
  },
  {
    id: "statement-password",
    q: "My statement PDF has a password. Is that safe?",
    a: ["Yes. The file and its password are read on your phone. Only the expense lines you approve are sent to your account."],
    tags: "pdf password statement upload",
  },
  {
    id: "spent",
    q: "Why is my spending total different from my bank's?",
    a: [
      "Broke Meter counts what you consumed, not every rupee that left the account: transfers between your own accounts and credit-card bill payments are left out (otherwise they'd count twice), refunds are taken off, and on a split bill only your share counts.",
      "Purchases you mark as someone else's are left out entirely.",
    ],
    tags: "total wrong different spend count refunds transfers split share",
  },
  {
    id: "not-counted",
    q: "Why does a payment say “not counted” or “Account not shown”?",
    a: [
      "Broke Meter never guesses. If a payment doesn't say which account paid, or has no readable date, it's listed so you can fix it rather than counted wrongly. A foreign amount is converted at that day's official rate; if no rate is available it's listed instead.",
    ],
    tags: "not counted account not shown unknown missing foreign usd",
  },
  {
    id: "balances",
    q: "How are my account balances calculated?",
    a: [
      "You enter (or your sheet gives) a balance on a date. Broke Meter then moves it forward: payments from that account come off, money in is added, and card bill payments lower what you owe on the card.",
      "If a payment happened on the same day as the balance and the order isn't clear, it says “order unknown” and asks you whether it happened before or after.",
    ],
    tags: "balance bank card dues calculate running same day order unknown",
  },
  {
    id: "voice",
    q: "Can I just say what I want?",
    a: [
      "Yes. Tap the mic at the top and say things like “Split 600 dinner with Priya and Meera”, “Priya paid me 300”, “Mark H&M as one-time”, “Set personal care budget to 6000” or “Show budget”. You can type instead.",
      "There's no AI: Broke Meter understands these kinds of sentences and shows what it understood. Nothing changes until you tap Do it, and splits, payments and expenses open the usual form filled in for you to check and save.",
      "If your browser has no voice input, tap the box and use your keyboard's mic.",
    ],
    tags: "voice speak say mic microphone dictate command talk speech assistant",
  },
  {
    id: "regular-family",
    q: "What are one-time, regular and family spends?",
    a: [
      "One-time (one payment, e.g. a jacket): counts against your month's total budget, but not against a category, and stays out of your daily average.",
      "Regular (every payment to a merchant, e.g. a massage every few weeks): counts in its category's budget and your total, but stays out of your daily average, so a big visit doesn't look like overspending.",
      "Family (every payment to a merchant, e.g. a plan you pay for a parent): not your spending and not in your budget, shown in its own Family card. Your bank balance still includes it.",
      "Open a transaction to set these. They're saved in the app only; your sheet is never changed.",
    ],
    tags: "one-time one off regular recurring family mom parent massage applecare budget average pace exclude",
  },
  {
    id: "splits",
    q: "Does Broke Meter move money when I settle a split?",
    a: [
      "No. It keeps track of who owes whom and can send a reminder with your UPI link. The money itself moves in your UPI app, and you record the payment in Broke Meter.",
    ],
    tags: "split settle pay upi money transfer owe remind",
  },
  {
    id: "currency",
    q: "Can I use other currencies?",
    a: [
      "Yes: rupees (default), US dollars, euros (Germany and the euro area), Singapore dollars, British pounds and Swiss francs.",
      "Settings → Currency changes what amounts are shown in. Each bank account or card, each person in Splits, and each expense you add by hand can have its own currency.",
      "Foreign amounts are converted at the official ECB rate for the day they happened (weekends use the last working day's rate). Your data, UPI links and your sheet stay in rupees.",
    ],
    tags: "currency dollar usd euro eur german sgd singapore pound gbp chf swiss convert exchange rate foreign abroad",
  },
  {
    id: "delete",
    q: "Can I download or delete my data?",
    a: ["Yes. In Profile you can export everything as a file, or delete your account, which removes all your data."],
    tags: "delete export download remove account erase",
  },
  {
    id: "cost",
    q: "Does it cost anything?",
    a: ["No. Broke Meter is free while it's in pilot."],
    tags: "cost price free pay subscription",
  },
  {
    id: "install",
    q: "How do I put it on my phone's home screen?",
    a: [
      "iPhone: open the link in Safari → Share → Add to Home Screen. Android: open it in Chrome → menu → Add to Home screen / Install app.",
      "Notifications on iPhone need the Home Screen version (iOS 16.4 or later).",
    ],
    tags: "install home screen app iphone android pwa notifications",
  },
  {
    id: "refresh",
    q: "How do I refresh?",
    a: ["Pull down on any screen, or tap the Broke Meter title at the top."],
    tags: "refresh update reload sync",
  },
  {
    id: "wrong",
    q: "Something looks wrong. What should I do?",
    a: ["Use Report a problem (in the menu or search). Say which screen and what you expected; you'll hear back within 7 days."],
    tags: "wrong bug problem error report help support contact",
  },
];

export type Capability = { title: string; points: string[] };

export const CAPABILITIES: Capability[] = [
  {
    title: "See where your money goes",
    points: [
      "Overview: what you've spent this month, compared with before, after refunds and without double-counted transfers.",
      "Categories and brands: food delivery vs dining out, quick commerce, travel and more, down to the restaurant or brand.",
      "Trends: spending by weekday and time of day.",
      "Subscriptions: renewals you pay for, and when they're due.",
      "Transactions: every expense with search and filters by category and payment method.",
    ],
  },
  {
    title: "Plan and stay on budget",
    points: [
      "Monthly budget by category and payment type, with how much is left and a daily allowance.",
      "Savings goal in rupees or as a percentage of income.",
      "Money in: salary, refunds, paybacks and cashback, grouped so you see real earnings.",
    ],
  },
  {
    title: "Know your balances",
    points: [
      "Bank, card dues, cash and wallets, each moved forward automatically from the payments and money in since the balance was taken.",
      "Anything it can't place is listed with the reason, never guessed.",
    ],
  },
  {
    title: "Split bills like Splitwise",
    points: [
      "Split equally, by amounts, percentages or shares; groups with a default split; repeating monthly bills.",
      "Who owes whom, part payments, the fewest payments to settle up, and reminders with your UPI link.",
      "Activity: a clear history of every change.",
    ],
  },
  {
    title: "Get your data in your way",
    points: [
      "Upload a bank or card statement (PDF, CSV or Excel). Duplicates skipped, unsure rows shown for you to tick.",
      "Add by hand in a few seconds.",
      "Connect your own Google Sheet, and let an assistant (Instinct, Claude, ChatGPT, Gemini or a bot) fill it from your email, with copy-paste prompts and a sheet check.",
      "It learns your category corrections for next time.",
    ],
  },
  {
    title: "Other currencies",
    points: [
      "Show everything in INR, USD, EUR, SGD, GBP or CHF.",
      "Accounts, cards and friends in Splits can each have their own currency; payments from abroad are converted at that day's official rate.",
    ],
  },
  {
    title: "Private by design",
    points: [
      "Your data is visible only to you; no bank passwords, no email access, no ads or trackers.",
      "Export or delete everything any time.",
    ],
  },
];
