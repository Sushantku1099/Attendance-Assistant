export type PushSubscription = { endpoint: string; expirationTime?: number | null; keys: { p256dh: string; auth: string } };
export interface Store {
  get<T = any>(key: string): Promise<T | null>;
  put(key: string, value: any, ttl?: number): Promise<void>;
  delete(key: string): Promise<void>;
}
export type Bindings = {
  SUBSCRIPTIONS_KV: KVNamespace;
  COORDINATOR: DurableObjectNamespace;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT: string;
  APP_AUTH_TOKEN: string;
  ALLOWED_ORIGINS: string;
  LEGACY_TOKEN_MIGRATION_UNTIL: string;
  STORE: Store;
};
