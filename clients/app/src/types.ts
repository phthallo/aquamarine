// Records as the API serializes them. Fields the client never reads are
// left to the index signature.

export interface Task {
  id: string;
  title: string;
  status: "inbox" | "planned" | "done" | string;
  position?: number;
  parent_id?: string | null;
  project_id?: string | null;
  tags: string[];
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface Project {
  id: string;
  name: string;
  color?: string | null;
  archived_at?: string | null;
  [key: string]: unknown;
}

export interface Page {
  id: string;
  title: string;
  body?: string;
  parent_id?: string | null;
  icon?: string | null;
  archived_at?: string | null;
  updated_at?: string;
  tags: string[];
  links: string[];
  [key: string]: unknown;
}

export interface Routine {
  id: string;
  name: string;
  icon?: string | null;
  [key: string]: unknown;
}

export interface Account {
  id: string;
  name: string;
  preferences?: Record<string, unknown>;
}

export interface Me {
  user: { id: string; name: string };
  account: Account;
  accounts: Account[];
  cursor: number;
}

export interface Change {
  id: number;
  type: string;
  record_id: string;
  record: Record<string, unknown> | null;
  action: "create" | "update" | "destroy";
}

export type Today = Record<string, unknown>;
