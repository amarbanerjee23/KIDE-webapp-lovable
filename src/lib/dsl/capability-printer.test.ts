import { describe, expect, it } from "vitest";
import { EXAMPLE_WORKSPACES, parseCapability } from "./index";
import { printCapabilityFile } from "./capability-printer";

describe("capability printer", () => {
  it("round-trips every example workspace capability file without errors or data loss", () => {
    for (const example of EXAMPLE_WORKSPACES) {
      const capFile = example.files.find((file) => file.kind === "cap");
      expect(capFile).toBeDefined();

      const original = parseCapability(capFile!.source);
      expect(original.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      expect(original.ast).not.toBeNull();

      const printed = printCapabilityFile(original.ast!);
      const reparsed = parseCapability(printed);
      expect(reparsed.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      expect(reparsed.ast).not.toBeNull();

      expect(reparsed.ast!.capabilities.length).toBe(original.ast!.capabilities.length);
      for (let i = 0; i < original.ast!.capabilities.length; i++) {
        const a = original.ast!.capabilities[i]!;
        const b = reparsed.ast!.capabilities[i]!;
        expect(b.name).toBe(a.name);
        expect(b.componentInterface).toEqual(a.componentInterface);
        expect(b.providesControlCapabilities).toEqual(a.providesControlCapabilities);
        expect(b.providesOutcomes).toEqual(a.providesOutcomes);
        expect(Boolean(b.requiredInitProcess)).toBe(Boolean(a.requiredInitProcess));
      }

      // Deterministic: printing twice produces byte-identical output.
      expect(printCapabilityFile(reparsed.ast!)).toBe(printed);
    }
  });

  it("prints Init blocks with parameters, responses, alarms, data, and operations", () => {
    const source = `Capability SafeDrive compatible component interface DriveUnit {
  Init {
    fire Commands [ Boot ( 1, "fast", true ) responses=> { Booted } ]
    subscribe alarms [ Overheat ( ) ]
    subscribe events [ Ready ( ) ]
    subscribe data [ Temp ( ) ]
    execute Operations [ SelfCheck ( ) ]
  }
  providesControlCapabilities {
    fireable commands : Drive, Stop
    receivable events : Ready
    raised alarms : Overheat
    subscribable DataPoints : Temp
  }
  providesOutcomes {
    receivable responses Booted
    receivable events Ready
    receivable alarms Overheat
    receivable dataPoints Temp
  }
}
`;
    const parsed = parseCapability(source);
    expect(parsed.diagnostics).toEqual([]);
    const printed = printCapabilityFile(parsed.ast!);
    const reparsed = parseCapability(printed);
    expect(reparsed.diagnostics).toEqual([]);
    expect(reparsed.ast?.capabilities[0]?.requiredInitProcess?.fireCommand[0]?.ref).toBe("Boot");
    expect(
      reparsed.ast?.capabilities[0]?.requiredInitProcess?.fireCommand[0]?.responseHandling?.[0]
        ?.response,
    ).toBe("Booted");
  });
});
