import { test } from "node:test";
import assert from "node:assert/strict";
import { createContactSchema } from "../../src/features/contact/contact.validation.js";

const submit = (fields = {}) =>
  createContactSchema.safeParse({
    name: "Jane Doe",
    email: "jane@example.com",
    phone: "+962791234567",
    message: "Hello",
    ...fields,
  });

test("a name with < or > is rejected", () => {
  for (const name of ["<img src=x onerror=alert(document.domain)>", "<b>Jane</b>", "Jane <", "> Jane"]) {
    const result = submit({ name });
    assert.equal(result.success, false, name);
    assert.deepEqual(result.error.issues.map((issue) => issue.path[0]), ["name"]);
  }
});

test("ordinary names are accepted in any language", () => {
  for (const name of ["Jane O'Brien-Smith", "محمد الأحمد", "José Ñandú", "Smith & Co. (Amman)", "H"]) {
    assert.equal(submit({ name }).success, true, name);
  }
});

test("the message stays free text: HTML is kept exactly as written", () => {
  const message = 'Our page shows <b>hello</b> instead of bold, and 3 < 5';
  assert.equal(submit({ message }).data.message, message);
});
