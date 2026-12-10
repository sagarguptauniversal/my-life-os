/* Shared reactive state and store constants (preserves IndexedDB my-life-os v3 schema). */
export const STORES = [
  'tx', 'budgets', 'debts', 'savings', 'tasks', 'habits',
  'goals', 'notes', 'journal', 'events', 'lists', 'vault', 'meta',
];

export const DB_VERSION = 3;

export const DEFAULT_WIDGETS = [
  'kpis', 'today', 'habits', 'productivity', 'reminders',
  'spending', 'deadlines', 'quick', 'recent',
];

export const WIDGET_NAMES = {
  kpis: 'Key numbers',
  today: "Today's plan",
  habits: "Today's habits",
  reminders: 'Reminders & alerts',
  deadlines: 'Upcoming deadlines',
  productivity: 'Weekly productivity',
  spending: 'Spending this month',
  recent: 'Recent transactions',
  quick: 'Quick add',
};

export const DEFAULT_SETTINGS = {
  id: 'settings',
  name: '',
  theme: 'system',
  currency: 'INR',
  openingBalance: 0,
  openingDate: '',
  dateFormat: 'DD/MM/YYYY',
  weekStart: 1,
  timezone: 'auto',
  sidebarCollapsed: false,
  expenseCats: ['Food', 'Shopping', 'Rent', 'Travel', 'Bills', 'Entertainment', 'Health', 'Education', 'Other'],
  incomeCats: ['Salary', 'Freelancing', 'Business', 'Pocket money', 'Gift', 'Other'],
  methods: ['UPI', 'Cash', 'Debit card', 'Credit card', 'Net banking', 'Wallet'],
  taskCats: ['Personal', 'Study', 'Work', 'Home', 'Health', 'Errands'],
  noteFolders: ['Personal', 'Study', 'Ideas'],
  catRules: [],
  focusLog: [],
  pomodoro: {
    focusMin: 25,
    shortBreakMin: 5,
    longBreakMin: 15,
    rounds: 4,
    dailyGoalMin: 100,
    autoBreak: false,
    autoFocus: false,
    sound: true,
    ambient: 'off',
    volume: 0.25,
  },
  ai: {
    provider: 'none',       // 'none' | 'ondevice' | 'ollama' | 'gemini' | 'groq' | 'openrouter'
    privacyTier: 'strict',  // 'strict' | 'redacted' | 'full_local'
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'llama3.2',
    geminiModel: 'gemini-2.5-flash',
    groqModel: 'llama-3.3-70b-versatile',
    openrouterModel: 'meta-llama/llama-3.3-70b-instruct:free',
    cloudFullConsent: false,
  },
  widgets: DEFAULT_WIDGETS.map(id => ({ id, on: true })),
  onboarded: false,
  notified: {},
  backupDismissedAt: 0,
};

export const S = {
  data: {},
  settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
  charts: [],
  route: 'home',
  notifs: [],
};

STORES.forEach(s => { S.data[s] = []; });
