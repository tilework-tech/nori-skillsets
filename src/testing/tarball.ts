import { gzipSync } from "node:zlib";

/** One entry of a test tarball: a regular file by default, or a symlink or directory. */
export type TarEntry =
  | { path: string; contents: string | Buffer; mode?: number }
  | { path: string; symlink: string }
  | { path: string; directory: true };

const header = (name: string, size: number, type: string, linkname = "", mode = 0o644): Buffer => {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, "utf8");
  block.write(mode.toString(8).padStart(7, "0") + "\0", 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.write("        ", 148, "ascii");
  block.write(type, 156, "ascii");
  block.write(linkname, 157, 100, "utf8");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return block;
};

const padded = (bytes: Buffer): Buffer =>
  Buffer.concat([bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)]);

/**
 * Builds a gzipped ustar archive the way `npm pack` and the v1 registrar lay one out. Names longer
 * than 100 bytes use a PAX `path` record, as GNU tar and node-tar write them.
 */
export const makeTarGz = (entries: ReadonlyArray<TarEntry>): Buffer => {
  const blocks: Array<Buffer> = [];
  for (const entry of entries) {
    if (Buffer.byteLength(entry.path) > 100) {
      const record = ` path=${entry.path}\n`;
      let length = record.length;
      while (`${length}${record}`.length !== length) length = `${length}${record}`.length;
      const pax = Buffer.from(`${length}${record}`, "utf8");
      blocks.push(header("PaxHeader", pax.length, "x"), padded(pax));
    }
    const name = entry.path.slice(0, 100);
    if ("symlink" in entry) blocks.push(header(name, 0, "2", entry.symlink));
    else if ("directory" in entry) blocks.push(header(name, 0, "5"));
    else {
      const bytes = Buffer.isBuffer(entry.contents)
        ? entry.contents
        : Buffer.from(entry.contents, "utf8");
      blocks.push(header(name, bytes.length, "0", "", entry.mode), padded(bytes));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
};
