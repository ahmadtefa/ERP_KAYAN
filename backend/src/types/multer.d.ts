// multer ships no types and the project does not install @types/multer; this
// declares only the one function the full-backup upload uses, so the upload
// can be written to a temporary file instead of held in memory.
declare module 'multer' {
  export function diskStorage(options: {
    destination?: string;
    filename?: (
      req: unknown,
      file: { originalname: string },
      callback: (error: Error | null, filename: string) => void,
    ) => void;
  }): unknown;
}
