import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { UserLanguage } from '@hisabai/shared';

export interface Messages {
  tagline: string;
  nav: {
    dashboard: string;
    dairy: string;
    customers: string;
    transactions: string;
    reports: string;
    settings: string;
  };
  common: {
    loading: string;
    save: string;
    saving: string;
    cancel: string;
    edit: string;
    archive: string;
    archived: string;
    close: string;
    search: string;
    retry: string;
    signOut: string;
    switchBusiness: string;
    languageLabel: string;
    hinglish: string;
    english: string;
    pagePrev: string;
    pageNext: string;
    showingCount: string;
    noData: string;
    downloadPdf: string;
    downloadingPdf: string;
    today: string;
    backToCustomers: string;
    viewAll: string;
    role: string;
  };
  roles: {
    owner: string;
    manager: string;
    staff: string;
  };
  login: {
    heading: string;
    subtitle: string;
    whatsappOnlyNote: string;
    step1: string;
    step2: string;
    step3: string;
    signingIn: string;
    invalidLink: string;
    noPasswordBadge: string;
  };
  dashboard: {
    title: string;
    todaySales: string;
    todayCollections: string;
    todayCredit: string;
    totalOutstanding: string;
    activeCustomers: string;
    trendTitle: string;
    daily: string;
    monthly: string;
    recentTransactions: string;
    quickAddCredit: string;
    quickRecordPayment: string;
    quickAddCustomer: string;
    noRecentTx: string;
  };
  customers: {
    title: string;
    addCustomer: string;
    editCustomer: string;
    searchPlaceholder: string;
    filterAll: string;
    filterDue: string;
    filterAdvance: string;
    filterSettled: string;
    includeArchived: string;
    nameLabel: string;
    namePlaceholder: string;
    phoneLabel: string;
    phonePlaceholder: string;
    balanceDue: string;
    balanceAdvance: string;
    balanceSettled: string;
    emptyList: string;
    archiveConfirmNonZero: string;
    nameRequired: string;
  };
  customerProfile: {
    statementTitle: string;
    openingBalance: string;
    closingBalance: string;
    currentBalance: string;
    fromDate: string;
    toDate: string;
    applyRange: string;
    addEntry: string;
    noEntries: string;
  };
  transactions: {
    title: string;
    newTransaction: string;
    filterCustomer: string;
    filterType: string;
    allCustomers: string;
    allTypes: string;
    typeLabel: string;
    customerLabel: string;
    selectCustomer: string;
    amountLabel: string;
    amountPlaceholder: string;
    reasonLabel: string;
    noteLabel: string;
    notePlaceholder: string;
    reverseAction: string;
    reversedBadge: string;
    reverseTitle: string;
    reversePrompt: string;
    reverseReasonLabel: string;
    reverseReasonPlaceholder: string;
    reverseSubmit: string;
    reasonRequired: string;
    amountInvalid: string;
    customerRequired: string;
    types: {
      CREDIT: string;
      PAYMENT: string;
      SALE: string;
      ADJUSTMENT: string;
      REVERSAL: string;
    };
  };
  reports: {
    title: string;
    dailyTab: string;
    monthlyTab: string;
    outstandingTab: string;
    statementTab: string;
    aiTab: string;
    aiPeriodLabel: string;
    aiLast7d: string;
    aiLast30d: string;
    aiLast90d: string;
    aiAnalyzeBtn: string;
    aiTopProducts: string;
    aiTipsTitle: string;
    aiNoProducts: string;
    aiBusiestDay: string;
    selectDate: string;
    selectMonth: string;
    selectCustomer: string;
    txCount: string;
    netAdjustments: string;
    totalAdvance: string;
    activeDayBreakdown: string;
  };
  settings: {
    title: string;
    businessProfile: string;
    businessNameLabel: string;
    businessTypeLabel: string;
    businessStatusLabel: string;
    ownerOnlyEditNote: string;
    whatsappSection: string;
    linkedPhoneLabel: string;
    languageSection: string;
    languageHelp: string;
    staffSection: string;
    noMembers: string;
    savedSuccess: string;
  };
}

const HINGLISH_MESSAGES: Messages = {
  tagline: 'Aapka Hisaab, Ab AI Ke Saath.',
  nav: {
    dashboard: 'Dashboard',
    dairy: 'Doodh / Dairy',
    customers: 'Grahak',
    transactions: 'Len-Den',
    reports: 'Reports',
    settings: 'Settings',
  },
  common: {
    loading: 'Load ho raha hai...',
    save: 'Save Karein',
    saving: 'Save ho raha hai...',
    cancel: 'Cancel',
    edit: 'Badlein',
    archive: 'Archive Karein',
    archived: 'Archived',
    close: 'Band Karein',
    search: 'Khojein',
    retry: 'Dobara Try Karein',
    signOut: 'Logout',
    switchBusiness: 'Dukaan / Business Badlein',
    languageLabel: 'Bhasha',
    hinglish: 'Hinglish',
    english: 'English',
    pagePrev: 'Pichhla',
    pageNext: 'Agla',
    showingCount: 'Dikhaye ja rahe hain',
    noData: 'Abhi koi record nahi hai.',
    downloadPdf: 'PDF Download Karein',
    downloadingPdf: 'PDF ban rahi hai...',
    today: 'Aaj',
    backToCustomers: 'Sabhi Grahak',
    viewAll: 'Sab Dekhein',
    role: 'Role',
  },
  roles: {
    owner: 'Malik (Owner)',
    manager: 'Manager',
    staff: 'Staff',
  },
  login: {
    heading: 'WhatsApp Magic Link se Login Karein',
    subtitle:
      'HisabAI Dashboard kholne ke liye sirf WhatsApp par bheja gaya secure login link use karein.',
    whatsappOnlyNote: 'Koi password ki zaroorat nahi — sirf 1-tap WhatsApp magic link.',
    step1: 'Apne WhatsApp par HisabAI bot chat kholein.',
    step2: 'Onboarding ke baad mila login link tap karein.',
    step3: 'Aap seedha apne business khata dashboard mein aa jayenge.',
    signingIn: 'Aapka HisabAI dashboard khul raha hai...',
    invalidLink:
      'Yeh login link invalid ya expire ho chuka hai. Kripya WhatsApp se naya link mangwayein.',
    noPasswordBadge: 'Sirf WhatsApp Magic Link',
  },
  dashboard: {
    title: 'Aaj Ka Hisaab',
    todaySales: 'Aaj Ki Cash Bikri',
    todayCollections: 'Aaj Vasooli (Jama)',
    todayCredit: 'Aaj Ka Udhaar',
    totalOutstanding: 'Kul Baaki (Udhaar)',
    activeCustomers: 'Active Grahak',
    trendTitle: 'Bikri aur Vasooli Trend',
    daily: 'Rozana (14 Din)',
    monthly: 'Mahina (6 Maah)',
    recentTransactions: 'Haal Ke Len-Den',
    quickAddCredit: '+ Udhaar Likhein',
    quickRecordPayment: '+ Jama Likhein',
    quickAddCustomer: '+ Naya Grahak',
    noRecentTx: 'Abhi tak koi len-den nahi hua hai.',
  },
  customers: {
    title: 'Grahak Khata',
    addCustomer: '+ Naya Grahak',
    editCustomer: 'Grahak Badlein',
    searchPlaceholder: 'Naam ya phone number se khojein...',
    filterAll: 'Sabhi',
    filterDue: 'Baaki Hai',
    filterAdvance: 'Advance Jama',
    filterSettled: 'Hisab Barabar',
    includeArchived: 'Archived bhi dikhayein',
    nameLabel: 'Grahak Ka Naam',
    namePlaceholder: 'Jaise: Ramesh Kirana',
    phoneLabel: 'Mobile Number (Optional)',
    phonePlaceholder: '10 digit number ya +91...',
    balanceDue: 'Baaki',
    balanceAdvance: 'Advance',
    balanceSettled: 'Barabar',
    emptyList: 'Koi grahak nahi mila.',
    archiveConfirmNonZero:
      'Is grahak ka balance zero nahi hai. Kya aap sach mein archive karna chahte hain?',
    nameRequired: 'Kripya grahak ka naam likhein.',
  },
  customerProfile: {
    statementTitle: 'Khata Statement',
    openingBalance: 'Shuruati Baaki',
    closingBalance: 'Aakhiri Baaki',
    currentBalance: 'Abhi Ka Kul Baaki',
    fromDate: 'Shuru Tarikh',
    toDate: 'Aakhiri Tarikh',
    applyRange: 'Dekhein',
    addEntry: '+ Nayi Entry',
    noEntries: 'Is tarikh mein koi entry nahi mili.',
  },
  transactions: {
    title: 'Len-Den Register',
    newTransaction: '+ Naya Len-Den',
    filterCustomer: 'Grahak',
    filterType: 'Type',
    allCustomers: 'Sabhi Grahak',
    allTypes: 'Sabhi Types',
    typeLabel: 'Len-Den Type',
    customerLabel: 'Grahak Chunein',
    selectCustomer: 'Grahak chunein...',
    amountLabel: 'Rakam (₹)',
    amountPlaceholder: 'Jaise: 500',
    reasonLabel: 'Wajah / Reason (Zaroori)',
    noteLabel: 'Vivaran / Note (Optional)',
    notePlaceholder: 'Samaan ya note likhein...',
    reverseAction: 'Reverse Karein',
    reversedBadge: 'Reversed',
    reverseTitle: 'Len-Den Reverse Karein',
    reversePrompt:
      'Purani entry delete nahi hogi — uska ulta compensating entry banega. Wajah likhein:',
    reverseReasonLabel: 'Reverse Ki Wajah',
    reverseReasonPlaceholder: 'Jaise: Galat rakam likhi gayi',
    reverseSubmit: 'Haan, Reverse Karein',
    reasonRequired: 'Kripya wajah likhein.',
    amountInvalid: 'Sahi rakam likhein (0 se zyada, max 2 decimal).',
    customerRequired: 'Kripya grahak chunein.',
    types: {
      CREDIT: 'Udhaar Diya',
      PAYMENT: 'Jama Mila',
      SALE: 'Cash Bikri',
      ADJUSTMENT: 'Adjustment',
      REVERSAL: 'Reversal',
    },
  },
  reports: {
    title: 'Business Reports & PDF',
    dailyTab: 'Rozana (Daily)',
    monthlyTab: 'Mahina (Monthly)',
    outstandingTab: 'Baaki List',
    statementTab: 'Grahak Statement',
    aiTab: 'AI Analysis',
    aiPeriodLabel: 'Samay Chunein',
    aiLast7d: 'Pichhle 7 Din',
    aiLast30d: 'Pichhle 30 Din',
    aiLast90d: 'Pichhle 90 Din',
    aiAnalyzeBtn: 'Analyze Karein',
    aiTopProducts: 'High-Demand Products',
    aiTipsTitle: 'Sales Badhane ke Tips',
    aiNoProducts:
      'Entries mein item ka naam likhein (jaise "Chini 2kg") taaki product demand dikh sake.',
    aiBusiestDay: 'Sabse Busy Din',
    selectDate: 'Tarikh Chunein',
    selectMonth: 'Mahina Chunein',
    selectCustomer: 'Grahak Chunein',
    txCount: 'Kul Entries',
    netAdjustments: 'Net Adjustments',
    totalAdvance: 'Kul Advance',
    activeDayBreakdown: 'Din-war Hisaab',
  },
  settings: {
    title: 'Business Settings',
    businessProfile: 'Dukaan / Business Profile',
    businessNameLabel: 'Business Ka Naam',
    businessTypeLabel: 'Business Type',
    businessStatusLabel: 'Account Status',
    ownerOnlyEditNote: 'Sirf Owner hi business ka naam badal sakte hain.',
    whatsappSection: 'WhatsApp Linked Number',
    linkedPhoneLabel: 'Registered WhatsApp Number',
    languageSection: 'Dashboard Bhasha',
    languageHelp: 'Apni pasand ki bhasha chunein (Hinglish ya English).',
    staffSection: 'Staff aur Roles',
    noMembers: 'Koi active member nahi mila.',
    savedSuccess: 'Badlaav save ho gaya.',
  },
};

const ENGLISH_MESSAGES: Messages = {
  tagline: 'Aapka Hisaab, Ab AI Ke Saath.',
  nav: {
    dashboard: 'Dashboard',
    dairy: 'Dairy',
    customers: 'Customers',
    transactions: 'Transactions',
    reports: 'Reports',
    settings: 'Settings',
  },
  common: {
    loading: 'Loading...',
    save: 'Save Changes',
    saving: 'Saving...',
    cancel: 'Cancel',
    edit: 'Edit',
    archive: 'Archive',
    archived: 'Archived',
    close: 'Close',
    search: 'Search',
    retry: 'Try Again',
    signOut: 'Sign out',
    switchBusiness: 'Switch Business',
    languageLabel: 'Language',
    hinglish: 'Hinglish',
    english: 'English',
    pagePrev: 'Previous',
    pageNext: 'Next',
    showingCount: 'Showing',
    noData: 'No records yet.',
    downloadPdf: 'Download PDF',
    downloadingPdf: 'Generating PDF...',
    today: 'Today',
    backToCustomers: 'All Customers',
    viewAll: 'View all',
    role: 'Role',
  },
  roles: {
    owner: 'Owner',
    manager: 'Manager',
    staff: 'Staff',
  },
  login: {
    heading: 'Sign in with WhatsApp Magic Link',
    subtitle:
      'Open the one-tap secure login link sent to your registered WhatsApp number to access your dashboard.',
    whatsappOnlyNote: 'No password needed — login via WhatsApp magic link only.',
    step1: 'Open your HisabAI chat on WhatsApp.',
    step2: 'Tap the magic login link received during setup.',
    step3: 'You will be signed directly into your business khata.',
    signingIn: 'Signing you in to HisabAI...',
    invalidLink:
      'This login link is invalid or has expired. Please request a fresh link from WhatsApp.',
    noPasswordBadge: 'WhatsApp Magic Link Only',
  },
  dashboard: {
    title: "Today's Overview",
    todaySales: "Today's Cash Sales",
    todayCollections: 'Payments Collected',
    todayCredit: 'Credit Added Today',
    totalOutstanding: 'Total Outstanding',
    activeCustomers: 'Active Customers',
    trendTitle: 'Sales & Collections Trend',
    daily: 'Daily (14 Days)',
    monthly: 'Monthly (6 Months)',
    recentTransactions: 'Recent Transactions',
    quickAddCredit: '+ Add Credit',
    quickRecordPayment: '+ Record Payment',
    quickAddCustomer: '+ Add Customer',
    noRecentTx: 'No transactions recorded yet.',
  },
  customers: {
    title: 'Customers',
    addCustomer: '+ Add Customer',
    editCustomer: 'Edit Customer',
    searchPlaceholder: 'Search by customer name or phone...',
    filterAll: 'All',
    filterDue: 'Due',
    filterAdvance: 'Advance',
    filterSettled: 'Settled',
    includeArchived: 'Show archived',
    nameLabel: 'Customer Name',
    namePlaceholder: 'e.g. Ramesh Kirana',
    phoneLabel: 'Phone Number (Optional)',
    phonePlaceholder: '10-digit mobile or +91...',
    balanceDue: 'Due',
    balanceAdvance: 'Advance',
    balanceSettled: 'Settled',
    emptyList: 'No matching customers found.',
    archiveConfirmNonZero: 'This customer has a non-zero balance. Confirm archiving anyway?',
    nameRequired: 'Customer name is required.',
  },
  customerProfile: {
    statementTitle: 'Ledger Statement',
    openingBalance: 'Opening Balance',
    closingBalance: 'Closing Balance',
    currentBalance: 'Current Outstanding',
    fromDate: 'From Date',
    toDate: 'To Date',
    applyRange: 'Filter',
    addEntry: '+ Add Entry',
    noEntries: 'No ledger entries found in this date range.',
  },
  transactions: {
    title: 'Transactions',
    newTransaction: '+ New Transaction',
    filterCustomer: 'Customer',
    filterType: 'Type',
    allCustomers: 'All Customers',
    allTypes: 'All Types',
    typeLabel: 'Transaction Type',
    customerLabel: 'Customer',
    selectCustomer: 'Select a customer...',
    amountLabel: 'Amount (₹)',
    amountPlaceholder: 'e.g. 500',
    reasonLabel: 'Adjustment Reason (Required)',
    noteLabel: 'Description / Note (Optional)',
    notePlaceholder: 'Item details or note...',
    reverseAction: 'Reverse',
    reversedBadge: 'Reversed',
    reverseTitle: 'Reverse Transaction',
    reversePrompt:
      'Ledger rows are append-only. This will record a compensating reversal entry. Enter reason:',
    reverseReasonLabel: 'Reversal Reason',
    reverseReasonPlaceholder: 'e.g. Entered wrong amount',
    reverseSubmit: 'Confirm Reversal',
    reasonRequired: 'Please enter a reason.',
    amountInvalid: 'Enter a valid amount (greater than 0, max 2 decimals).',
    customerRequired: 'Please select a customer.',
    types: {
      CREDIT: 'Credit (Udhaar)',
      PAYMENT: 'Payment (Jama)',
      SALE: 'Cash Sale',
      ADJUSTMENT: 'Adjustment',
      REVERSAL: 'Reversal',
    },
  },
  reports: {
    title: 'Reports & PDF Exports',
    dailyTab: 'Daily',
    monthlyTab: 'Monthly',
    outstandingTab: 'Outstanding',
    statementTab: 'Customer Statement',
    aiTab: 'AI Analysis',
    aiPeriodLabel: 'Analysis Window',
    aiLast7d: 'Last 7 Days',
    aiLast30d: 'Last 30 Days',
    aiLast90d: 'Last 90 Days',
    aiAnalyzeBtn: 'Refresh Analysis',
    aiTopProducts: 'High-Demand Products',
    aiTipsTitle: 'Tips to Improve Sales',
    aiNoProducts: 'Add item names in transaction notes (e.g. "Sugar 2kg") to track product demand.',
    aiBusiestDay: 'Busiest Day',
    selectDate: 'Select Date',
    selectMonth: 'Select Month',
    selectCustomer: 'Select Customer',
    txCount: 'Transactions',
    netAdjustments: 'Net Adjustments',
    totalAdvance: 'Total Customer Advance',
    activeDayBreakdown: 'Daily Breakdown',
  },
  settings: {
    title: 'Settings',
    businessProfile: 'Business Profile',
    businessNameLabel: 'Business Name',
    businessTypeLabel: 'Business Type',
    businessStatusLabel: 'Account Status',
    ownerOnlyEditNote: 'Only the business Owner can update the business name.',
    whatsappSection: 'WhatsApp Linked Phone',
    linkedPhoneLabel: 'Registered WhatsApp Number',
    languageSection: 'Dashboard Language',
    languageHelp: 'Switch between Hinglish and English labels.',
    staffSection: 'Staff & Roles',
    noMembers: 'No active team members found.',
    savedSuccess: 'Saved successfully.',
  },
};

const STORAGE_KEY = 'hisabai_language';

interface I18nContextValue {
  lang: UserLanguage;
  setLang: (lang: UserLanguage) => void;
  t: Messages;
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'hinglish',
  setLang: () => undefined,
  t: HINGLISH_MESSAGES,
});

function readStoredLang(): UserLanguage {
  if (typeof window === 'undefined') {
    return 'hinglish';
  }
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return stored === 'en' ? 'en' : 'hinglish';
}

export function I18nProvider({
  children,
  initialLang,
}: {
  children: ReactNode;
  initialLang?: UserLanguage;
}) {
  const [lang, setLangState] = useState<UserLanguage>(() => initialLang ?? readStoredLang());

  const setLang = useCallback((nextLang: UserLanguage) => {
    setLangState(nextLang);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, nextLang);
    }
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang,
      t: lang === 'en' ? ENGLISH_MESSAGES : HINGLISH_MESSAGES,
    }),
    [lang, setLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
