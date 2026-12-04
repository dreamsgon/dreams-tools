export type ObjectInfo = { etag: string; size: number; httpMetadata: { contentType: string } };
export type StoredObject = ObjectInfo & {
  body: ReadableStream<Uint8Array> | null;
  json<T = unknown>(): Promise<T>;
  arrayBuffer(): Promise<ArrayBuffer>;
};
export type PutOptions = {
  onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
  httpMetadata?: { contentType?: string };
};
export interface Bucket {
  get(key: string): Promise<StoredObject | null>;
  head(key: string): Promise<ObjectInfo | null>;
  put(key: string, body: string | ArrayBuffer | Uint8Array, options?: PutOptions): Promise<{ etag: string } | null>;
}
/** A browser upload form: POST `fields` plus the file (as `file`) to `url`. */
export type UploadForm = { url: string; fields: Record<string, string> };
/**
 * Everything the app asks of storage. S3Bucket (lib/storage.ts) is the hosted implementation; LocalBucket
 * (lib/local-bucket.ts) keeps the same files in a folder for the Game Master OS desktop build.
 */
export interface AppBucket extends Bucket {
  delete(key: string): Promise<void>;
  /** A short-lived address the browser (or a server fetch) can read the object from without credentials. */
  signedGet(key: string): Promise<string>;
  /** A short-lived form that lets the browser upload exactly `size` bytes of `contentType` to `key`. */
  uploadForm(key: string, contentType: string, size: number, now?: Date): UploadForm;
}
