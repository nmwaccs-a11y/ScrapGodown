// The demo runs the backend's SQL in the browser. These types let the frontend
// compile on its own, without a backend checkout.
declare module '@backend/scripts/fixtures.mjs' {
  type Run = (transaction: any) => Promise<any>;
  export const demoPassword: string;
  export const fixtures: Record<'admin' | 'unloader' | 'unloader2', { id: string; name: string; role: string }>;
  export function asStaff(db: any, role: string, fn: Run): Promise<any>;
  export function command(db: any, role: string, operation: string, body: unknown, id?: string): Promise<any>;
  export function seedStaff(db: any): Promise<void>;
  export function reconcile(db: any): Promise<unknown>;
}
