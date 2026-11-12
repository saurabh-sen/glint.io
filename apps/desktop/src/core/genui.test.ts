import { describe, expect, it } from "vitest";
import { answerSpec, parseUi, splitUi, withoutUi } from "./genui";

const types = (spec: ReturnType<typeof answerSpec>) => spec.elements[spec.root].children!.map((k) => spec.elements[k].type);

describe("genui", () => {
  it("splits the ui block from the text", () => {
    const r = splitUi('Here are the sizes.\n\n```ui\n{"type":"Metric","props":{"label":"Downloads","value":"2.1G"}}\n```');
    expect(r.text).toBe("Here are the sizes.");
    expect(r.ui).toContain('"Metric"');
    expect(withoutUi("plain")).toBe("plain");
  });

  it("accepts valid trees, tolerates props beside type, drops unknown nodes", () => {
    expect(parseUi('{"type":"Metric","label":"Gold","value":7500}')).toMatchObject({ type: "Metric", props: { label: "Gold", value: 7500 } });
    const t = parseUi('{"type":"Stack","props":{"direction":"row"},"children":[{"type":"Metric","props":{"label":"a","value":"1"}},{"type":"Chart","props":{}}]}');
    expect(t?.children).toHaveLength(1);
    expect(parseUi('{"type":"Table","props":{"columns":[],"rows":[]}}')).toBeNull();
    expect(parseUi("not json")).toBeNull();
  });

  it("turns markdown + ui into one flat spec", () => {
    const spec = answerSpec("Folder sizes", "Downloads is the biggest.\n\n- one\n- two\n\n```ui\n{\"type\":\"Table\",\"props\":{\"columns\":[\"Folder\",\"Size\"],\"rows\":[[\"Downloads\",\"2.1G\"]]}}\n```");
    expect(types(spec)).toEqual(["Heading", "Text", "List", "Table"]);
  });

  it("skips a headline the text already starts with, and keeps a broken ui block as code", () => {
    expect(types(answerSpec("Narendra Modi.", "Narendra Modi. He has been PM since 2014."))).toEqual(["Text"]);
    expect(types(answerSpec("The PM is **Narendra Modi**, who has been serving i…", "The PM is **Narendra Modi**, who has been serving in this role since 2014."))).toEqual(["Text"]);
    expect(types(answerSpec("Done", "ok\n```ui\n{oops\n```"))).toEqual(["Heading", "Text", "Code"]);
  });
});
