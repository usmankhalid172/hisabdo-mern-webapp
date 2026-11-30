import { createClient } from "@/lib/supabase/client";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { validateDateRestrictions } from "@/lib/validations/formDateValidation";
import {
  convertFromPKR,
  convertToPKR,
  getUserCurrency,
} from "@/services/currencyService";

export interface Customer {
  id: string;
  client_uuid?: string;
  version?: number;
  updated_at?: string;
  deleted_at?: string | null;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  opening_balance: number;
  currency: string;
  notes?: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface Income {
  id: string;
  client_uuid?: string;
  version?: number;
  updated_at?: string;
  deleted_at?: string | null;
  amount: number;
  customer_id?: string | null;
  category_id?: string | null;
  income_date: string;
  description: string;
  payment_method: string;
  image_path?: string | null;
  metadata?: Record<string, unknown>;
  created_at?: string;
}

export interface Expense {
  id: string;
  client_uuid?: string;
  version?: number;
  updated_at?: string;
  deleted_at?: string | null;
  amount: number;
  customer_id?: string | null;
  category_id?: string | null;
  expense_date: string;
  description: string;
  payment_method: string;
  image_path?: string | null;
  metadata?: Record<string, unknown>;
  created_at?: string;
}

export interface LedgerTransaction {
  id: string;
  client_uuid?: string;
  user_id?: string;
  version?: number;
  updated_at?: string;
  deleted_at?: string | null;
  customerId: string;
  amount: number;
  type: "received" | "paid";
  category: string;
  date: string;
  note?: string;
  imagePath?: string;
  metadata?: Record<string, unknown>;
}

type SupabaseRow = Record<string, any>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createClientUuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    return (char === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function asMetadata(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function isRemoteUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function normalizeCustomer(row: SupabaseRow): Customer {
  const metadata = asMetadata(row.metadata);
  return {
    ...row,
    client_uuid: row.client_uuid,
    opening_balance: Number(metadata.opening_balance ?? row.opening_balance ?? 0),
    currency: String(metadata.currency ?? row.currency ?? "PKR"),
    address: String(metadata.address ?? row.address ?? ""),
    metadata,
  } as Customer;
}

function normalizeIncome(row: SupabaseRow): Income {
  const metadata = asMetadata(row.metadata);
  return {
    ...row,
    income_date: row.income_date ?? row.date,
    description: row.description ?? row.note ?? "",
    payment_method: String(metadata.payment_method ?? row.payment_method ?? "cash"),
    category_id: String(metadata.legacy_category ?? row.categories?.name ?? row.category_id ?? "Sales"),
    image_path: row.image_path ?? undefined,
    metadata,
  } as Income;
}

function normalizeExpense(row: SupabaseRow): Expense {
  const metadata = asMetadata(row.metadata);
  return {
    ...row,
    expense_date: row.expense_date ?? row.date,
    description: row.description ?? row.note ?? "",
    payment_method: String(metadata.payment_method ?? row.payment_method ?? "cash"),
    category_id: String(metadata.legacy_category ?? row.categories?.name ?? row.category_id ?? "General"),
    image_path: row.image_path ?? undefined,
    metadata,
  } as Expense;
}

export interface LedgerRow {
  id: string;
  date: string;
  type: "Purchase" | "Expense" | "Payment Received" | "Payment Sent";
  rawType: "income" | "expense" | "received" | "paid";
  amount: number;
  note: string;
  category: string;
  runningBalance: number;
  sourceTable: "income" | "expenses" | "ledger_transactions";
}

const DEFAULT_CUSTOMERS: Customer[] = [];
const DEFAULT_INCOMES: Income[] = [];
const DEFAULT_EXPENSES: Expense[] = [];
const DEFAULT_LEDGER_TXS: LedgerTransaction[] = [];

export class HisabDoService {
  private async resolveCategoryId(userId: string, value: string | null | undefined, type: "receivable" | "payable"): Promise<string | null> {
    if (!value) return null;
    if (isRemoteUuid(value)) return value;

    const supabase = createClient();
    const { data, error } = await supabase
      .from("categories")
      .select("id")
      .eq("user_id", userId)
      .eq("name", value)
      .eq("type", type)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) throw error;
    if (data?.id) return data.id;

    const clientUuid = createClientUuid();
    const { data: created, error: createError } = await supabase
      .from("categories")
      .insert([{ user_id: userId, client_uuid: clientUuid, name: value, type, version: 1 }])
      .select("id")
      .single();
    if (createError) throw createError;
    return created?.id ?? null;
  }

  private getStorageKey(userId: string, key: string) {
    return `hisabdo_${userId || "guest"}_${key}`;
  }

  private getLocal<T>(userId: string, key: string, fallback: T): T {
    if (typeof window === "undefined") return fallback;
    try {
      const data = localStorage.getItem(this.getStorageKey(userId, key));
      if (!data) return fallback;
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) {
        const cleaned = parsed.filter((item: any) => {
          if (!item || !item.id) return true;
          const id = String(item.id);
          if (["cust-1", "cust-2", "cust-3", "cust-4", "cust-5"].includes(id)) return false;
          if (["inc-1", "inc-2", "inc-3", "inc-4", "inc-5"].includes(id)) return false;
          if (["exp-1", "exp-2", "exp-3", "exp-4", "exp-5"].includes(id)) return false;
          if (["ltx-1", "ltx-2", "ltx-3", "ltx-4", "ltx-5", "ltx-6", "ltx-7"].includes(id)) return false;
          return true;
        });
        if (cleaned.length !== parsed.length) {
          localStorage.setItem(this.getStorageKey(userId, key), JSON.stringify(cleaned));
          return cleaned as unknown as T;
        }
      }
      return parsed;
    } catch {
      return fallback;
    }
  }

  private setLocal<T>(userId: string, key: string, val: T): void {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem(this.getStorageKey(userId, key), JSON.stringify(val));
    } catch (e) {
      console.warn("Storage write error:", e);
    }
  }

  clearAllData(userId: string): void {
    if (typeof window === "undefined") return;
    try {
      const keys = ["customers", "incomes", "expenses", "ledger_txs"];
      for (const k of keys) {
        localStorage.removeItem(this.getStorageKey(userId, k));
        localStorage.removeItem(this.getStorageKey("guest", k));
        localStorage.removeItem(this.getStorageKey("demo-user-1", k));
      }
      localStorage.removeItem("hisabdo_customers");
      localStorage.removeItem("hisabdo_expenses");
      localStorage.removeItem("hisabdo_transactions");
    } catch {}
  }

  // ==================== CUSTOMERS ====================
  private async getRawCustomers(userId: string): Promise<Customer[]> {
    const fallback = this.getLocal<Customer[]>(userId, "customers", DEFAULT_CUSTOMERS);
    if (userId === "guest") return fallback;
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("customers")
        .select("*")
        .eq("user_id", userId)
        .is("deleted_at", null)
        .order("created_at", { ascending: false });
      if (error) throw error;
      const customers = (data ?? []).map((row) => normalizeCustomer(row as SupabaseRow));
      this.setLocal(userId, "customers", customers);
      return customers;
    } catch (err) {
      console.error("getCustomers failed, using local cache:", err);
    }
    return fallback;
  }

  async getCustomers(userId: string): Promise<Customer[]> {
    const rawCustomers = await this.getRawCustomers(userId);
    const targetCurrency = getUserCurrency();
    if (targetCurrency === "PKR") return rawCustomers;

    return Promise.all(
      rawCustomers.map(async (customer) => ({
        ...customer,
        opening_balance: await convertFromPKR(customer.opening_balance, targetCurrency),
        currency: targetCurrency,
      }))
    );
  }

  async addCustomer(userId: string, customer: Omit<Customer, "id" | "created_at">): Promise<Customer> {
    const selectedCurrency = getUserCurrency();
    const pkrOpeningBalance = await convertToPKR(
      Number(customer.opening_balance || 0),
      selectedCurrency
    );
    const clientUuid = customer.client_uuid || createClientUuid();
    const metadata = {
      ...asMetadata(customer.metadata),
      opening_balance: pkrOpeningBalance,
      currency: "PKR",
      address: customer.address || "",
    };
    const newCust: Customer = {
      ...customer,
      opening_balance: pkrOpeningBalance,
      currency: "PKR",
      id: `local-${clientUuid}`,
      client_uuid: clientUuid,
      version: 1,
      metadata,
      created_at: new Date().toISOString(),
    };

    if (userId !== "guest" && isRemoteUuid(userId)) {
      try {
      const supabase = createClient();
        const { data, error } = await supabase.from("customers").insert([{
          user_id: userId,
          client_uuid: clientUuid,
          name: customer.name,
          phone: customer.phone || null,
          email: customer.email || null,
          notes: customer.notes || null,
          metadata,
          version: 1,
        }]).select().single();
        if (error) throw error;
        if (data) {
          const saved = normalizeCustomer(data as SupabaseRow);
          if (selectedCurrency === "PKR") return saved;
          return {
            ...saved,
            opening_balance: await convertFromPKR(saved.opening_balance, selectedCurrency),
            currency: selectedCurrency,
          };
        }
      } catch (error) {
        console.warn("Customer cloud save failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawCustomers(userId);
    const updated = [newCust, ...list.filter((c) => c.id !== newCust.id)];
    this.setLocal(userId, "customers", updated);
    if (selectedCurrency === "PKR") return newCust;
    return {
      ...newCust,
      opening_balance: await convertFromPKR(newCust.opening_balance, selectedCurrency),
      currency: selectedCurrency,
    };
  }

  async updateCustomer(userId: string, id: string, updates: Partial<Customer>): Promise<Customer> {
    const selectedCurrency = getUserCurrency();
    const pkrOpeningBalance =
      updates.opening_balance !== undefined
        ? await convertToPKR(Number(updates.opening_balance), selectedCurrency)
        : undefined;

    const list = await this.getRawCustomers(userId);
    let updatedCust: Customer | null = null;
    const normalizedUpdates: Partial<Customer> = {
      ...updates,
      ...(pkrOpeningBalance !== undefined ? { opening_balance: pkrOpeningBalance } : {}),
      currency: "PKR",
    };

    const updatedList = list.map ((c) => {
      if (c.id === id) {
        updatedCust = { ...c, ...normalizedUpdates };
        return updatedCust;
      }
      return c;
    });

    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      const current = list.find((c) => c.id === id) ?? null;
      try {
      const supabase = createClient();
        const metadata = {
          ...asMetadata(current?.metadata),
          ...asMetadata(updates.metadata),
          ...(pkrOpeningBalance !== undefined ? { opening_balance: pkrOpeningBalance } : {}),
          currency: "PKR",
          ...(updates.address !== undefined ? { address: updates.address } : {}),
        };
        const payload: SupabaseRow = {
          ...(updates.name !== undefined ? { name: updates.name } : {}),
          ...(updates.phone !== undefined ? { phone: updates.phone || null } : {}),
          ...(updates.email !== undefined ? { email: updates.email || null } : {}),
          ...(updates.notes !== undefined ? { notes: updates.notes || null } : {}),
          metadata,
          version: Number(current?.version || 1) + 1,
          updated_at: new Date().toISOString(),
        };
        const { error } = await supabase.from("customers").update(payload).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Customer cloud update failed; keeping the local copy:", error);
      }
    }

    if (updatedCust) {
      const savedCust: Customer = updatedCust;
      this.setLocal(userId, "customers", updatedList);
      if (selectedCurrency === "PKR") return savedCust;
      return {
        ...savedCust,
        opening_balance: await convertFromPKR(savedCust.opening_balance, selectedCurrency),
        currency: selectedCurrency,
      };
    }
    throw new Error("Customer not found");
  }

  async deleteCustomer(userId: string, id: string): Promise<void> {
    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      try {
        const supabase = createClient();
        const { error } = await supabase.from("customers").update({
          deleted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Customer cloud delete failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawCustomers(userId);
    this.setLocal(userId, "customers", list.filter((c) => c.id !== id));
  }

  // ==================== INCOMES ====================
  private async getRawIncomes(userId: string): Promise<Income[]> {
    const fallback = this.getLocal<Income[]>(userId, "incomes", DEFAULT_INCOMES);
    if (userId === "guest") return fallback;
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("income")
        .select("*, categories(name)")
        .eq("user_id", userId)
        .is("deleted_at", null)
        .order("date", { ascending: false });
      if (error) throw error;
      const incomes = (data ?? []).map((row) => normalizeIncome(row as SupabaseRow));
      this.setLocal(userId, "incomes", incomes);
      return incomes;
    } catch (err) {
      console.error("getIncomes failed, using local cache:", err);
    }
    return fallback;
  }

  async getIncomes(userId: string): Promise<Income[]> {
    const rawIncomes = await this.getRawIncomes(userId);
    const targetCurrency = getUserCurrency();
    if (targetCurrency === "PKR") return rawIncomes;

    return Promise.all(
      rawIncomes.map(async (income) => ({
        ...income,
        amount: await convertFromPKR(income.amount, targetCurrency),
      }))
    );
  }

  async addIncome(userId: string, income: Omit<Income, "id" | "created_at">): Promise<Income> {
    const numAmount = Number(income.amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      throw new Error("Amount must be greater than zero");
    }

    const category = income.category_id ? String(income.category_id).trim() : "";
    if (!category) {
      throw new Error("Category is required");
    }

    const dateStr = income.income_date ? String(income.income_date).trim() : "";
    const dateCheck = validateDateRestrictions(dateStr);
    if (!dateCheck.isValid) {
      throw new Error(dateCheck.error || "Invalid transaction date");
    }

    const selectedCurrency = getUserCurrency();
    const pkrAmount = await convertToPKR(numAmount, selectedCurrency);

    const clientUuid = income.client_uuid || createClientUuid();
    const categoryLabel = category;
    const metadata = {
      ...asMetadata(income.metadata),
      legacy_category: isRemoteUuid(categoryLabel) ? undefined : categoryLabel,
      payment_method: income.payment_method || "cash",
      currency: "PKR",
      base_currency: "PKR",
      exchange_rate: 1,
    };
    const newInc: Income = {
      ...income,
      amount: pkrAmount,
      id: `local-${clientUuid}`,
      client_uuid: clientUuid,
      version: 1,
      metadata,
      image_path: income.image_path || undefined,
      created_at: new Date().toISOString(),
    };

    if (userId !== "guest" && isRemoteUuid(userId)) {
      try {
        const supabase = createClient();
        const categoryId = await this.resolveCategoryId(userId, categoryLabel, "receivable");
        const { data, error } = await supabase.from("income").insert([{
          user_id: userId,
          client_uuid: clientUuid,
          customer_id: isRemoteUuid(income.customer_id) ? income.customer_id : null,
          category_id: categoryId,
          amount: pkrAmount,
          date: income.income_date,
          note: income.description || null,
          image_path: income.image_path || null,
          metadata,
          version: 1,
        }]).select().single();
        if (error) throw error;
        if (data) {
          const saved = normalizeIncome(data as SupabaseRow);
          if (selectedCurrency === "PKR") return saved;
          return {
            ...saved,
            amount: await convertFromPKR(saved.amount, selectedCurrency),
          };
        }
      } catch (error) {
        console.warn("Income cloud save failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawIncomes(userId);
    const updated = [newInc, ...list];
    this.setLocal(userId, "incomes", updated);
    if (selectedCurrency === "PKR") return newInc;
    return {
      ...newInc,
      amount: await convertFromPKR(newInc.amount, selectedCurrency),
    };
  }

  async deleteIncome(userId: string, id: string): Promise<void> {
    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      try {
        const supabase = createClient();
        const { error } = await supabase.from("income").update({ deleted_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Income cloud delete failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawIncomes(userId);
    this.setLocal(userId, "incomes", list.filter((i) => i.id !== id));
  }

  async updateIncome(userId: string, id: string, updates: Partial<Income>): Promise<Income> {
    const selectedCurrency = getUserCurrency();
    let pkrAmount: number | undefined;
    if (updates.amount !== undefined) {
      const numAmount = Number(updates.amount);
      if (isNaN(numAmount) || numAmount <= 0) {
        throw new Error("Amount must be greater than zero");
      }
      pkrAmount = await convertToPKR(numAmount, selectedCurrency);
    }

    const list = await this.getRawIncomes(userId);
    let updatedItem: Income | null = null;
    const normalizedUpdates: Partial<Income> = {
      ...updates,
      ...(pkrAmount !== undefined ? { amount: pkrAmount } : {}),
    };
    const updatedList = list.map((i) => {
      if (i.id === id) {
        updatedItem = { ...i, ...normalizedUpdates };
        return updatedItem;
      }
      return i;
    });

    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      try {
        const supabase = createClient();
        const current = list.find((item) => item.id === id);
        const nextCategory = String(updates.category_id ?? current?.category_id ?? "Sales");
        const categoryId = updates.category_id !== undefined
          ? await this.resolveCategoryId(userId, nextCategory, "receivable")
          : undefined;
        const metadata = {
          ...asMetadata(current?.metadata),
          ...asMetadata(updates.metadata),
          legacy_category: isRemoteUuid(nextCategory) ? undefined : nextCategory,
          payment_method: updates.payment_method ?? current?.payment_method ?? "cash",
        };
        const payload: SupabaseRow = {
          ...(pkrAmount !== undefined ? { amount: pkrAmount } : {}),
          ...(updates.customer_id !== undefined ? { customer_id: isRemoteUuid(updates.customer_id) ? updates.customer_id : null } : {}),
          ...(updates.income_date !== undefined ? { date: updates.income_date } : {}),
          ...(updates.description !== undefined ? { note: updates.description || null } : {}),
          ...(updates.category_id !== undefined ? { category_id: categoryId } : {}),
          ...(updates.image_path !== undefined ? { image_path: updates.image_path || null, metadata } : { metadata }),
          version: Number(current?.version || 1) + 1,
          updated_at: new Date().toISOString(),
        };
        const { error } = await supabase.from("income").update(payload).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Income cloud update failed; keeping the local copy:", error);
      }
    }

    if (updatedItem) {
      const savedIncome: Income = updatedItem;
      this.setLocal(userId, "incomes", updatedList);
      if (selectedCurrency === "PKR") return savedIncome;
      return {
        ...savedIncome,
        amount: await convertFromPKR(savedIncome.amount, selectedCurrency),
      };
    }
    throw new Error("Income record not found");
  }

  // ==================== EXPENSES ====================
  private async getRawExpenses(userId: string): Promise<Expense[]> {
    const fallback = this.getLocal<Expense[]>(userId, "expenses", DEFAULT_EXPENSES);
    if (userId === "guest") return fallback;
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("expenses")
        .select("*, categories(name)")
        .eq("user_id", userId)
        .is("deleted_at", null)
        .order("date", { ascending: false });
      if (error) throw error;
      const expenses = (data ?? []).map((row) => normalizeExpense(row as SupabaseRow));
      this.setLocal(userId, "expenses", expenses);
      return expenses;
    } catch (err) {
      console.error("getExpenses failed, using local cache:", err);
    }
    return fallback;
  }

  async getExpenses(userId: string): Promise<Expense[]> {
    const rawExpenses = await this.getRawExpenses(userId);
    const targetCurrency = getUserCurrency();
    if (targetCurrency === "PKR") return rawExpenses;

    return Promise.all(
      rawExpenses.map(async (expense) => ({
        ...expense,
        amount: await convertFromPKR(expense.amount, targetCurrency),
      }))
    );
  }

  async addExpense(userId: string, expense: Omit<Expense, "id" | "created_at">): Promise<Expense> {
    const numAmount = Number(expense.amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      throw new Error("Amount must be greater than zero");
    }

    const category = expense.category_id ? String(expense.category_id).trim() : "";
    if (!category) {
      throw new Error("Category is required");
    }

    const dateStr = expense.expense_date ? String(expense.expense_date).trim() : "";
    const dateCheck = validateDateRestrictions(dateStr);
    if (!dateCheck.isValid) {
      throw new Error(dateCheck.error || "Invalid transaction date");
    }

    const selectedCurrency = getUserCurrency();
    const pkrAmount = await convertToPKR(numAmount, selectedCurrency);

    const clientUuid = expense.client_uuid || createClientUuid();
    const categoryLabel = category;
    const metadata = {
      ...asMetadata(expense.metadata),
      legacy_category: isRemoteUuid(categoryLabel) ? undefined : categoryLabel,
      payment_method: expense.payment_method || "cash",
      currency: "PKR",
      base_currency: "PKR",
      exchange_rate: 1,
    };
    const newExp: Expense = {
      ...expense,
      amount: pkrAmount,
      id: `local-${clientUuid}`,
      client_uuid: clientUuid,
      version: 1,
      metadata,
      image_path: expense.image_path || undefined,
      created_at: new Date().toISOString(),
    };

    if (userId !== "guest" && isRemoteUuid(userId)) {
      try {
        const supabase = createClient();
        const categoryId = await this.resolveCategoryId(userId, categoryLabel, "payable");
        const { data, error } = await supabase.from("expenses").insert([{
          user_id: userId,
          client_uuid: clientUuid,
          customer_id: isRemoteUuid(expense.customer_id) ? expense.customer_id : null,
          category_id: categoryId,
          amount: pkrAmount,
          date: expense.expense_date,
          note: expense.description || null,
          image_path: expense.image_path || null,
          metadata,
          version: 1,
        }]).select().single();
        if (error) throw error;
        if (data) {
          const saved = normalizeExpense(data as SupabaseRow);
          if (selectedCurrency === "PKR") return saved;
          return {
            ...saved,
            amount: await convertFromPKR(saved.amount, selectedCurrency),
          };
        }
      } catch (error) {
        console.warn("Expense cloud save failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawExpenses(userId);
    const updated = [newExp, ...list];
    this.setLocal(userId, "expenses", updated);
    if (selectedCurrency === "PKR") return newExp;
    return {
      ...newExp,
      amount: await convertFromPKR(newExp.amount, selectedCurrency),
    };
  }

  async deleteExpense(userId: string, id: string): Promise<void> {
    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      try {
        const supabase = createClient();
        const { error } = await supabase.from("expenses").update({ deleted_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Expense cloud delete failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawExpenses(userId);
    this.setLocal(userId, "expenses", list.filter((e) => e.id !== id));
  }

  async updateExpense(userId: string, id: string, updates: Partial<Expense>): Promise<Expense> {
    const selectedCurrency = getUserCurrency();
    let pkrAmount: number | undefined;
    if (updates.amount !== undefined) {
      const numAmount = Number(updates.amount);
      if (isNaN(numAmount) || numAmount <= 0) {
        throw new Error("Amount must be greater than zero");
      }
      pkrAmount = await convertToPKR(numAmount, selectedCurrency);
    }

    const list = await this.getRawExpenses(userId);
    let updatedItem: Expense | null = null;
    const normalizedUpdates: Partial<Expense> = {
      ...updates,
      ...(pkrAmount !== undefined ? { amount: pkrAmount } : {}),
    };
    const updatedList = list.map((e) => {
      if (e.id === id) {
        updatedItem = { ...e, ...normalizedUpdates };
        return updatedItem;
      }
      return e;
    });

    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      try {
        const supabase = createClient();
        const current = list.find((item) => item.id === id);
        const nextCategory = String(updates.category_id ?? current?.category_id ?? "General");
        const categoryId = updates.category_id !== undefined
          ? await this.resolveCategoryId(userId, nextCategory, "payable")
          : undefined;
        const metadata = {
          ...asMetadata(current?.metadata),
          ...asMetadata(updates.metadata),
          legacy_category: isRemoteUuid(nextCategory) ? undefined : nextCategory,
          payment_method: updates.payment_method ?? current?.payment_method ?? "cash",
        };
        const payload: SupabaseRow = {
          ...(pkrAmount !== undefined ? { amount: pkrAmount } : {}),
          ...(updates.customer_id !== undefined ? { customer_id: isRemoteUuid(updates.customer_id) ? updates.customer_id : null } : {}),
          ...(updates.expense_date !== undefined ? { date: updates.expense_date } : {}),
          ...(updates.description !== undefined ? { note: updates.description || null } : {}),
          ...(updates.category_id !== undefined ? { category_id: categoryId } : {}),
          ...(updates.image_path !== undefined ? { image_path: updates.image_path || null, metadata } : { metadata }),
          version: Number(current?.version || 1) + 1,
          updated_at: new Date().toISOString(),
        };
        const { error } = await supabase.from("expenses").update(payload).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Expense cloud update failed; keeping the local copy:", error);
      }
    }

    if (updatedItem) {
      const savedExpense: Expense = updatedItem;
      this.setLocal(userId, "expenses", updatedList);
      if (selectedCurrency === "PKR") return savedExpense;
      return {
        ...savedExpense,
        amount: await convertFromPKR(savedExpense.amount, selectedCurrency),
      };
    }
    throw new Error("Expense record not found");
  }

  // ==================== DIRECT LEDGER PAYMENTS ====================
  private async getRawLedgerTransactions(userId: string): Promise<LedgerTransaction[]> {
    const fallback = this.getLocal<LedgerTransaction[]>(userId, "ledger_txs", DEFAULT_LEDGER_TXS);
    if (userId === "guest") return fallback;
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("ledger_transactions")
        .select("*")
        .eq("user_id", userId)
        .is("deleted_at", null)
        .order("date", { ascending: false });
      if (error) throw error;
      const transactions = (data ?? []).map((row) => ({
        id: row.id,
        client_uuid: row.client_uuid,
        user_id: row.user_id,
        version: row.version,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
        customerId: row.customer_id,
        amount: Number(row.amount),
        type: row.type,
        category: row.category ?? "Payment",
        date: row.date,
        note: row.note ?? "",
        imagePath: row.image_path ?? asMetadata(row.metadata).image_path as string | undefined,
        metadata: asMetadata(row.metadata),
      })) as LedgerTransaction[];
      this.setLocal(userId, "ledger_txs", transactions);
      return transactions;
    } catch (err) {
      console.error("getLedgerTransactions failed, using local cache:", err);
    }
    return fallback;
  }

  async getLedgerTransactions(userId: string): Promise<LedgerTransaction[]> {
    const rawTransactions = await this.getRawLedgerTransactions(userId);
    const targetCurrency = getUserCurrency();
    if (targetCurrency === "PKR") return rawTransactions;

    return Promise.all(
      rawTransactions.map(async (tx) => ({
        ...tx,
        amount: await convertFromPKR(tx.amount, targetCurrency),
      }))
    );
  }

  async addLedgerTransaction(userId: string, tx: Omit<LedgerTransaction, "id">): Promise<LedgerTransaction> {
    const selectedCurrency = getUserCurrency();
    const pkrAmount = await convertToPKR(Number(tx.amount), selectedCurrency);

    const clientUuid = tx.client_uuid || createClientUuid();
    const newTx: LedgerTransaction = {
      ...tx,
      amount: pkrAmount,
      id: `local-${clientUuid}`,
      client_uuid: clientUuid,
      user_id: userId,
      version: 1,
    };

    if (userId !== "guest" && isRemoteUuid(userId)) {
      try {
        const supabase = createClient();
        const { data, error } = await supabase.from("ledger_transactions").insert([{
          user_id: userId,
          client_uuid: clientUuid,
          customer_id: isRemoteUuid(tx.customerId) ? tx.customerId : null,
          amount: pkrAmount,
          type: tx.type,
          category: tx.category || "Payment",
          date: tx.date,
          note: tx.note || null,
          image_path: tx.imagePath || null,
          metadata: tx.metadata || {},
          version: 1,
        }]).select().single();
        if (error) throw error;
        if (data) {
          const saved: LedgerTransaction = {
            ...newTx,
            id: data.id,
            client_uuid: data.client_uuid,
            user_id: data.user_id,
            version: data.version,
            updated_at: data.updated_at,
          };
          if (selectedCurrency === "PKR") return saved;
          return {
            ...saved,
            amount: await convertFromPKR(saved.amount, selectedCurrency),
          };
        }
      } catch (error) {
        console.warn("Ledger transaction cloud save failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawLedgerTransactions(userId);
    const updated = [newTx, ...list];
    this.setLocal(userId, "ledger_txs", updated);
    if (selectedCurrency === "PKR") return newTx;
    return {
      ...newTx,
      amount: await convertFromPKR(newTx.amount, selectedCurrency),
    };
  }

  async deleteLedgerTransaction(userId: string, id: string): Promise<void> {
    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      try {
        const supabase = createClient();
        const { error } = await supabase.from("ledger_transactions").update({ deleted_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Ledger transaction cloud delete failed; keeping the local copy:", error);
      }
    }

    const list = await this.getRawLedgerTransactions(userId);
    this.setLocal(userId, "ledger_txs", list.filter((t) => t.id !== id));
  }

  async updateLedgerTransaction(userId: string, id: string, updates: Partial<LedgerTransaction>): Promise<LedgerTransaction> {
    const selectedCurrency = getUserCurrency();
    const pkrAmount =
      updates.amount !== undefined
        ? await convertToPKR(Number(updates.amount), selectedCurrency)
        : undefined;

    const list = await this.getRawLedgerTransactions(userId);
    let updatedItem: LedgerTransaction | null = null;
    const normalizedUpdates: Partial<LedgerTransaction> = {
      ...updates,
      ...(pkrAmount !== undefined ? { amount: pkrAmount } : {}),
    };
    const updatedList = list.map((t) => {
      if (t.id === id) {
        updatedItem = { ...t, ...normalizedUpdates };
        return updatedItem;
      }
      return t;
    });

    if (userId !== "guest" && isRemoteUuid(userId) && isRemoteUuid(id)) {
      try {
        const supabase = createClient();
        const payload: SupabaseRow = {
          ...(updates.customerId !== undefined ? { customer_id: isRemoteUuid(updates.customerId) ? updates.customerId : null } : {}),
          ...(pkrAmount !== undefined ? { amount: pkrAmount } : {}),
          ...(updates.type !== undefined ? { type: updates.type } : {}),
          ...(updates.category !== undefined ? { category: updates.category } : {}),
          ...(updates.date !== undefined ? { date: updates.date } : {}),
          ...(updates.note !== undefined ? { note: updates.note || null } : {}),
          ...(updates.imagePath !== undefined ? { image_path: updates.imagePath || null } : {}),
          ...(updates.metadata !== undefined ? { metadata: updates.metadata } : {}),
          version: Number(list.find((item) => item.id === id)?.version || 1) + 1,
          updated_at: new Date().toISOString(),
        };
        const { error } = await supabase.from("ledger_transactions").update(payload).eq("id", id).eq("user_id", userId);
        if (error) throw error;
      } catch (error) {
        console.warn("Ledger transaction cloud update failed; keeping the local copy:", error);
      }
    }

    if (updatedItem) {
      const savedLedgerTx: LedgerTransaction = updatedItem;
      this.setLocal(userId, "ledger_txs", updatedList);
      if (selectedCurrency === "PKR") return savedLedgerTx;
      return {
        ...savedLedgerTx,
        amount: await convertFromPKR(savedLedgerTx.amount, selectedCurrency),
      };
    }
    throw new Error("Ledger transaction record not found");
  }

  // ==================== COMPUTED CUSTOMER LEDGER & RUNNING BALANCE ====================
  private computeRawCustomerLedgerTimeline(
    customers: Customer[],
    incomes: Income[],
    expenses: Expense[],
    payments: LedgerTransaction[],
    customerId: string
  ): { rows: LedgerRow[]; summary: { totalPurchases: number; totalPaymentsReceived: number; totalPaymentsSent: number; netBalance: number } } {
    const customer = customers.find((c) => c.id === customerId);
    const openingBalance = customer ? Number(customer.opening_balance || 0) : 0;

    type TempRow = {
      id: string;
      date: string;
      type: "Purchase" | "Expense" | "Payment Received" | "Payment Sent";
      rawType: "income" | "expense" | "received" | "paid";
      amount: number;
      note: string;
      category: string;
      sourceTable: "income" | "expenses" | "ledger_transactions";
    };

    const tempRows: TempRow[] = [];

    incomes
      .filter((i) => i.customer_id === customerId)
      .forEach((i) => {
        tempRows.push({
          id: i.id,
          date: i.income_date,
          type: "Purchase",
          rawType: "income",
          amount: Number(i.amount),
          note: i.description || "Purchase / Credit Sale",
          category: i.category_id || "Sales",
          sourceTable: "income",
        });
      });

    expenses
      .filter((e) => e.customer_id === customerId)
      .forEach((e) => {
        tempRows.push({
          id: e.id,
          date: e.expense_date,
          type: "Expense",
          rawType: "expense",
          amount: Number(e.amount),
          note: e.description || "Expense / Return",
          category: e.category_id || "Expenses",
          sourceTable: "expenses",
        });
      });

    payments
      .filter((p) => p.customerId === customerId)
      .forEach((p) => {
        tempRows.push({
          id: p.id,
          date: p.date,
          type: p.type === "received" ? "Payment Received" : "Payment Sent",
          rawType: p.type,
          amount: Number(p.amount),
          note: p.note || (p.type === "received" ? "Payment Received (Jama)" : "Payment Sent (Naam)"),
          category: p.category || "Payment",
          sourceTable: "ledger_transactions",
        });
      });

    tempRows.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    let running = openingBalance;
    const finalRows: LedgerRow[] = [];

    for (const r of tempRows) {
      let delta = 0;
      if (r.type === "Purchase") delta = r.amount;
      else if (r.type === "Expense") delta = -r.amount;
      else if (r.type === "Payment Sent") delta = r.amount;
      else if (r.type === "Payment Received") delta = -r.amount;

      running += delta;

      finalRows.push({
        ...r,
        runningBalance: running,
      });
    }

    const totalPurchases = tempRows.filter((r) => r.type === "Purchase").reduce((acc, r) => acc + r.amount, 0);
    const totalPaymentsReceived = tempRows.filter((r) => r.type === "Payment Received").reduce((acc, r) => acc + r.amount, 0);
    const totalPaymentsSent = tempRows.filter((r) => r.type === "Payment Sent").reduce((acc, r) => acc + r.amount, 0);

    return {
      rows: finalRows.reverse(),
      summary: {
        totalPurchases,
        totalPaymentsReceived,
        totalPaymentsSent,
        netBalance: running,
      },
    };
  }

  async getCustomerLedgerTimeline(userId: string, customerId: string): Promise<{ rows: LedgerRow[]; summary: { totalPurchases: number; totalPaymentsReceived: number; totalPaymentsSent: number; netBalance: number } }> {
    const [customers, incomes, expenses, payments] = await Promise.all([
      this.getRawCustomers(userId),
      this.getRawIncomes(userId),
      this.getRawExpenses(userId),
      this.getRawLedgerTransactions(userId),
    ]);

    const rawTimeline = this.computeRawCustomerLedgerTimeline(
      customers,
      incomes,
      expenses,
      payments,
      customerId
    );
    const targetCurrency = getUserCurrency();
    if (targetCurrency === "PKR") return rawTimeline;

    const convertedRows = await Promise.all(
      rawTimeline.rows.map(async (row) => ({
        ...row,
        amount: await convertFromPKR(row.amount, targetCurrency),
        runningBalance: await convertFromPKR(row.runningBalance, targetCurrency),
      }))
    );

    return {
      rows: convertedRows,
      summary: {
        totalPurchases: await convertFromPKR(rawTimeline.summary.totalPurchases, targetCurrency),
        totalPaymentsReceived: await convertFromPKR(rawTimeline.summary.totalPaymentsReceived, targetCurrency),
        totalPaymentsSent: await convertFromPKR(rawTimeline.summary.totalPaymentsSent, targetCurrency),
        netBalance: await convertFromPKR(rawTimeline.summary.netBalance, targetCurrency),
      },
    };
  }

  async getDashboardMetrics(userId: string) {
    const [customers, incomes, expenses, payments] = await Promise.all([
      this.getRawCustomers(userId),
      this.getRawIncomes(userId),
      this.getRawExpenses(userId),
      this.getRawLedgerTransactions(userId),
    ]);

    let totalReceivable = 0;
    let totalPayable = 0;

    for (const cust of customers) {
      const { summary } = this.computeRawCustomerLedgerTimeline(
        customers,
        incomes,
        expenses,
        payments,
        cust.id
      );
      if (summary.netBalance > 0) {
        totalReceivable += summary.netBalance;
      } else if (summary.netBalance < 0) {
        totalPayable += Math.abs(summary.netBalance);
      }
    }

    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    const monthlyIncome = incomes
      .filter((i) => {
        const d = new Date(i.income_date);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
      })
      .reduce((sum, i) => sum + Number(i.amount), 0);

    const monthlyExpenses = expenses
      .filter((e) => {
        const d = new Date(e.expense_date);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
      })
      .reduce((sum, e) => sum + Number(e.amount), 0);

    const rawNetBalance = totalReceivable - totalPayable;
    const rawCashFlowProfit = monthlyIncome - monthlyExpenses;
    const targetCurrency = getUserCurrency();

    if (targetCurrency === "PKR") {
      return {
        totalReceivable,
        totalPayable,
        netBalance: rawNetBalance,
        monthlyIncome,
        monthlyExpenses,
        cashFlowProfit: rawCashFlowProfit,
        totalCustomers: customers.length,
        totalTransactions: incomes.length + expenses.length + payments.length,
      };
    }

    return {
      totalReceivable: await convertFromPKR(totalReceivable, targetCurrency),
      totalPayable: await convertFromPKR(totalPayable, targetCurrency),
      netBalance: await convertFromPKR(rawNetBalance, targetCurrency),
      monthlyIncome: await convertFromPKR(monthlyIncome, targetCurrency),
      monthlyExpenses: await convertFromPKR(monthlyExpenses, targetCurrency),
      cashFlowProfit: await convertFromPKR(rawCashFlowProfit, targetCurrency),
      totalCustomers: customers.length,
      totalTransactions: incomes.length + expenses.length + payments.length,
    };
  }

  // ==================== REMINDER MESSAGES ====================
  getReminderMessage(params: {
    customerName: string;
    currency: string;
    netBalance: number;
    shopName: string;
    shopPhone?: string;
    language?: "en" | "ur" | "ur-Roman";
  }): string {
    const lang = params.language || "ur-Roman";
    const amount = Math.abs(params.netBalance).toLocaleString();
    const isReceivable = params.netBalance >= 0;

    if (lang === "ur") {
      return isReceivable
        ? `السلام علیکم ${params.customerName}،\nآپ کے ذمہ ${params.currency} ${amount} بقایا ہیں۔ برائے مہربانی جلد ادا کریں۔ شکریہ!\n-${params.shopName}`
        : `السلام علیکم ${params.customerName}،\nآپ کی طرف سے ${params.currency} ${amount} ایڈوانس وصول ہوچکے ہیں۔ شکریہ!\n-${params.shopName}`;
    }

    if (lang === "ur-Roman") {
      return isReceivable
        ? `Assalam-o-Alaikum ${params.customerName},\n\nAap ke zimme *${params.shopName}* ka ${params.currency} ${amount} baqaya hai. Baraye meherbani jald ada karein.\n\nShukriya!`
        : `Assalam-o-Alaikum ${params.customerName},\n\n*${params.shopName}* ko aap ki taraf se ${params.currency} ${amount} advance wasool ho chuka hai.\n\nShukriya!`;
    }

    return isReceivable
      ? `Dear ${params.customerName},\n\nThis is a friendly reminder from *${params.shopName}*. You have an outstanding balance of ${params.currency} ${amount}. Kindly clear your payment at your earliest convenience.\n\nThank you!`
      : `Dear ${params.customerName},\n\nThank you for your advance payment of ${params.currency} ${amount} to *${params.shopName}*.\n\nBest regards!`;
  }

  generateWhatsAppReminderUrl(params: {
    customerName: string;
    phone?: string | null;
    currency: string;
    netBalance: number;
    shopName: string;
    shopPhone?: string;
    language?: "en" | "ur" | "ur-Roman";
    totalPurchases?: number;
    totalPayments?: number;
  }): string {
    const rawPhone = (params.phone || "").trim();
    if (!rawPhone) return "";
    let cleanPhone = rawPhone.replace(/[^0-9]/g, "");
    if (cleanPhone.startsWith("0")) {
      cleanPhone = "92" + cleanPhone.slice(1);
    }
    const message = this.getReminderMessage(params);
    return cleanPhone ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}` : "";
  }

  generateSmsReminderUrl(params: {
    customerName: string;
    phone?: string | null;
    currency: string;
    netBalance: number;
    shopName: string;
    shopPhone?: string;
    language?: "en" | "ur" | "ur-Roman";
  }): string {
    const rawPhone = (params.phone || "").trim();
    if (!rawPhone) return "";
    const cleanPhone = rawPhone.replace(/[^0-9+]/g, "");
    const message = this.getReminderMessage(params);
    return cleanPhone ? `sms:${cleanPhone}?body=${encodeURIComponent(message)}` : "";
  }

  // ==================== STATEMENT PDF GENERATOR ====================
  generateStatementPDF(params: {
    businessName: string;
    businessAddress: string;
    businessPhone: string;
    customer: Customer;
    timeline: LedgerRow[];
    summary: { totalPurchases: number; totalPaymentsReceived: number; totalPaymentsSent: number; netBalance: number };
    currency: string;
  }) {
    const doc = new jsPDF();

    doc.setFillColor(26, 35, 126);
    doc.rect(0, 0, 210, 36, "F");

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(20);
    doc.setFont("helvetica", "bold");
    doc.text(params.businessName || "HisabDo Enterprise", 14, 18);

    doc.setFontSize(9);
    doc.setFont("helvetica", "normal");
    doc.text(`${params.businessAddress} | Tel: ${params.businessPhone}`, 14, 26);
    doc.text("CUSTOMER STATEMENT / KHATA LEDGER", 14, 32);

    doc.setTextColor(30, 41, 59);
    doc.setFillColor(248, 249, 253);
    doc.roundedRect(14, 42, 182, 28, 3, 3, "F");

    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text("Statement For:", 20, 50);
    doc.setFont("helvetica", "normal");
    doc.text(`${params.customer.name} (${params.customer.phone})`, 50, 50);

    if (params.customer.address) {
      doc.setFont("helvetica", "bold");
      doc.text("Address:", 20, 56);
      doc.setFont("helvetica", "normal");
      doc.text(params.customer.address, 50, 56);
    }

    doc.setFont("helvetica", "bold");
    doc.text("Statement Date:", 20, 64);
    doc.setFont("helvetica", "normal");
    doc.text(new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }), 50, 64);

    const isReceivable = params.summary.netBalance >= 0;
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(isReceivable ? 26 : 229, isReceivable ? 35 : 57, isReceivable ? 126 : 53);
    doc.text(
      `Net Balance: ${params.currency} ${Math.abs(params.summary.netBalance).toLocaleString()}`,
      130,
      52
    );
    doc.setFontSize(8);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(100, 116, 139);
    doc.text(isReceivable ? "(Receivable from Customer)" : "(Merchant Owes Customer)", 130, 58);

    const tableBody = [...params.timeline].reverse().map((row) => {
      const debit = row.type === "Purchase" || row.type === "Payment Sent" ? `${params.currency} ${row.amount.toLocaleString()}` : "-";
      const credit = row.type === "Payment Received" || row.type === "Expense" ? `${params.currency} ${row.amount.toLocaleString()}` : "-";
      const running = `${params.currency} ${row.runningBalance.toLocaleString()}`;

      return [
        new Date(row.date).toLocaleDateString(),
        row.type,
        row.note,
        debit,
        credit,
        running,
      ];
    });

    autoTable(doc, {
      startY: 75,
      head: [["Date", "Entry Type", "Description / Notes", "Debit (+)", "Credit (-)", "Balance"]],
      body: tableBody,
      headStyles: {
        fillColor: [26, 35, 126],
        textColor: [255, 255, 255],
        fontStyle: "bold",
        fontSize: 9,
      },
      styles: {
        fontSize: 8,
        cellPadding: 3,
        textColor: [30, 41, 59],
      },
      alternateRowStyles: {
        fillColor: [248, 249, 253],
      },
      columnStyles: {
        0: { cellWidth: 24 },
        1: { cellWidth: 32 },
        2: { cellWidth: 50 },
        3: { cellWidth: 26, halign: "right" },
        4: { cellWidth: 26, halign: "right" },
        5: { cellWidth: 24, halign: "right", fontStyle: "bold" },
      },
    });

    const finalY = (doc as any).lastAutoTable.finalY + 8;
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(110, finalY, 86, 32, 2, 2, "F");

    doc.setFontSize(9);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(71, 85, 105);
    doc.text(`Total Purchases:`, 115, finalY + 8);
    doc.text(`${params.currency} ${params.summary.totalPurchases.toLocaleString()}`, 190, finalY + 8, { align: "right" });

    doc.text(`Total Payments Received:`, 115, finalY + 16);
    doc.text(`${params.currency} ${params.summary.totalPaymentsReceived.toLocaleString()}`, 190, finalY + 16, { align: "right" });

    doc.setFont("helvetica", "bold");
    doc.setTextColor(26, 35, 126);
    doc.text(`Net Outstanding:`, 115, finalY + 25);
    doc.text(`${params.currency} ${params.summary.netBalance.toLocaleString()}`, 190, finalY + 25, { align: "right" });

    doc.setFontSize(8);
    doc.setFont("helvetica", "italic");
    doc.setTextColor(148, 163, 184);
    doc.text("Generated securely via HisabDo Accounting Web App", 105, 285, { align: "center" });

    doc.save(`HisabDo_Statement_${params.customer.name.replace(/\s+/g, "_")}.pdf`);
  }
}

export const hisabDoService = new HisabDoService();