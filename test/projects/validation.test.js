import { test } from "node:test";
import assert from "node:assert/strict";
import { createProjectSchema, updateProjectSchema } from "../../src/features/projects/project.validation.js";

const project = {
  name: { ar: "مشروع", en: "Project" },
  description: { ar: "وصف", en: "Description" },
  slug: "project",
  coverImage: "https://res.cloudinary.com/demo/image/upload/v1/cover.png",
  category: "64b000000000000000000001",
};
const withLink = (url) => ({ links: [{ type: "website", url }] });

const BAD_URLS = [
  "javascript:alert(1)",
  "JavaScript:alert(1)",
  " javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "mailto:a@example.com",
  "ftp://example.com",
  "example.com",
  "",
];
const GOOD_URLS = [
  "https://example.com",
  "http://example.com/path?x=1#y",
  "https://play.google.com/store/apps/details?id=com.example&hl=ar",
  "https://مثال.com/صفحة",
];

test("project links must be http or https, on create and update", () => {
  assert.equal(createProjectSchema.safeParse(project).success, true);

  for (const url of BAD_URLS) {
    for (const result of [
      createProjectSchema.safeParse({ ...project, ...withLink(url) }),
      updateProjectSchema.safeParse(withLink(url)),
    ]) {
      assert.equal(result.success, false, url);
      assert.deepEqual(result.error.issues[0].path, ["links", 0, "url"]);
      assert.equal(result.error.issues[0].message, "Must be a valid http or https URL.");
    }
  }

  for (const url of GOOD_URLS) {
    assert.equal(createProjectSchema.safeParse({ ...project, ...withLink(url) }).success, true, url);
    assert.equal(updateProjectSchema.parse(withLink(url)).links[0].url, url);
  }
});

const card = { from: "#f9c44a", to: "#EE9F1C", text: "dark", size: "wide" };

test("a project's card is optional, and filled in with defaults", () => {
  assert.equal(createProjectSchema.parse(project).card, undefined);
  assert.equal(updateProjectSchema.parse({}).card, undefined);

  const expected = { ...card, picture: 1, focus: "top", tagline: { ar: "", en: "" } };
  assert.deepEqual(createProjectSchema.parse({ ...project, card }).card, expected);
  assert.deepEqual(updateProjectSchema.parse({ card }).card, expected);
  assert.deepEqual(
    updateProjectSchema.parse({ card: { ...card, tagline: { ar: " جملة ", en: "Line" } } }).card.tagline,
    { ar: "جملة", en: "Line" },
  );
});

test("a card with a bad color, size or line is refused", () => {
  const bad = [
    { ...card, from: "red" },
    { ...card, to: "#fff" },
    { ...card, from: "#f9c44a;background:url(//x)" },
    { ...card, size: "huge" },
    { ...card, text: "white" },
    { ...card, focus: "bottom" },
    { ...card, picture: 1.5 },
    { ...card, picture: "first" },
    { ...card, tagline: { ar: "a".repeat(91), en: "" } },
    { from: card.from },
    "wide",
  ];
  for (const value of bad) {
    assert.equal(updateProjectSchema.safeParse({ card: value }).success, false, JSON.stringify(value));
    assert.equal(createProjectSchema.safeParse({ ...project, card: value }).success, false);
  }
});

test("the database model keeps a card and leaves it out when there is none", async () => {
  const { Project } = await import("../../src/features/projects/project.model.js");
  const saved = new Project({ ...project, card: updateProjectSchema.parse({ card }).card });
  await saved.validate();
  assert.equal(saved.toObject().card.size, "wide");
  assert.equal(new Project(project).toObject().card, undefined);
});
