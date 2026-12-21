/**
 * The Cardano status dialog applies dark text to all of its content because
 * the shared Dropdown uses white text on a white background.
 */
import fs from "fs";
import path from "path";

const read = (file: string) =>
  fs.readFileSync(path.join(__dirname, file), "utf8");

test("status modal contrast wiring: dark theme token scoped to the Cardano status container", () => {
  // 1) The module defines the scoped class with the dark theme token.
  const scss = read("style.module.scss");
  expect(scss).toMatch(/\.cardanoStatusContent\s*\{[^}]*color:\s*\$font-dark/);

  // 2) The token is the dark ink color (readable on the white container).
  const vars = read("../../styles/_var.scss");
  expect(vars).toMatch(/\$font-dark:\s*#151a1a/);

  // 3) cardano-send.tsx imports the module and applies the class.
  const page = read("cardano-send.tsx");
  expect(page).toMatch(/import style from "\.\/style\.module\.scss"/);
  expect(page).toMatch(/style\["cardanoStatusContent"\]/);

  // 4) The class sits on the opening tag of the "Transaction status" dialog.
  const dialog = page.indexOf('aria-label="Transaction status"');
  expect(dialog).toBeGreaterThan(-1);
  const openTagStart = page.lastIndexOf("<div", dialog);
  expect(openTagStart).toBeGreaterThan(-1);
  const openTagEnd = page.indexOf(">", openTagStart);
  expect(openTagEnd).toBeGreaterThan(openTagStart);
  expect(page.slice(openTagStart, openTagEnd)).toContain(
    'style["cardanoStatusContent"]'
  );

  // 5) The full status content lives inside that styled container:
  //    heading, unknown/no-resend copy, tx id, history error, actions.
  const closeIdx = page.indexOf("</TransxStatus>", dialog);
  expect(closeIdx).toBeGreaterThan(dialog);
  const subtree = page.slice(dialog, closeIdx);
  expect(subtree).toContain("Transaction pending");
  expect(subtree).toContain("do not resend");
  expect(subtree).toContain('aria-label="Transaction id"');
  expect(subtree).toContain('role="alert"');
  expect(subtree).toContain("Refresh status");
  expect(subtree).toContain("View activity");
});
