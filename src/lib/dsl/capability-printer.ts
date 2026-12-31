import type {
  ActionNode,
  ActionRefNode,
  CapabilitiesOutcomeNode,
  CapabilityFileNode,
  CapabilityNode,
  ControlCapabilitiesNode,
  PrimitiveValue,
} from "./ast";

/**
 * Deterministic printer for the capability language (`.cap`).
 * Produces canonical, diff-friendly source that round-trips cleanly through
 * `parseCapability` while preserving Init blocks, control capabilities, and outcomes.
 */
export function printCapabilityFile(file: CapabilityFileNode): string {
  return file.capabilities.map(printCapability).join("\n");
}

export function printCapability(capability: CapabilityNode): string {
  const interfaces =
    capability.componentInterface.length > 0 ? capability.componentInterface.join(", ") : "Device";
  const lines: string[] = [
    `Capability ${capability.name} compatible component interface ${interfaces} {`,
  ];

  if (capability.requiredInitProcess && hasInitContent(capability.requiredInitProcess)) {
    lines.push(printInitAction(capability.requiredInitProcess));
  }

  if (
    capability.providesControlCapabilities &&
    hasControlContent(capability.providesControlCapabilities)
  ) {
    lines.push(printControlCapabilities(capability.providesControlCapabilities));
  }

  if (capability.providesOutcomes && hasOutcomeContent(capability.providesOutcomes)) {
    lines.push(printCapabilitiesOutcome(capability.providesOutcomes));
  }

  lines.push("}");
  return `${lines.join("\n")}\n`;
}

function hasInitContent(action: ActionNode): boolean {
  return (
    action.fireCommand.length > 0 ||
    action.raiseAlarm.length > 0 ||
    action.publishEvent.length > 0 ||
    action.triggerDataPoint.length > 0 ||
    action.executeOperation.length > 0
  );
}

function hasControlContent(control: ControlCapabilitiesNode): boolean {
  return (
    control.commands.length > 0 ||
    control.events.length > 0 ||
    control.alarms.length > 0 ||
    control.dataPoints.length > 0
  );
}

function hasOutcomeContent(outcome: CapabilitiesOutcomeNode): boolean {
  return (
    outcome.responses.length > 0 ||
    outcome.events.length > 0 ||
    outcome.alarms.length > 0 ||
    outcome.dataPoints.length > 0
  );
}

function printInitAction(action: ActionNode): string {
  const body: string[] = [];
  if (action.fireCommand.length > 0) {
    body.push(`    fire Commands [ ${action.fireCommand.map(printActionRef).join(", ")} ]`);
  }
  if (action.raiseAlarm.length > 0) {
    body.push(`    subscribe alarms [ ${action.raiseAlarm.map(printActionRef).join(", ")} ]`);
  }
  if (action.publishEvent.length > 0) {
    body.push(`    subscribe events [ ${action.publishEvent.map(printActionRef).join(", ")} ]`);
  }
  if (action.triggerDataPoint.length > 0) {
    body.push(`    subscribe data [ ${action.triggerDataPoint.map(printActionRef).join(", ")} ]`);
  }
  if (action.executeOperation.length > 0) {
    body.push(
      `    execute Operations [ ${action.executeOperation.map(printActionRef).join(", ")} ]`,
    );
  }
  return `  Init {\n${body.join("\n")}\n  }`;
}

function printActionRef(item: ActionRefNode): string {
  const args =
    item.parameterValues.length > 0
      ? `( ${item.parameterValues.map(formatPrimitive).join(", ")} )`
      : "( )";
  if (item.responseHandling && item.responseHandling.length > 0) {
    const responses = item.responseHandling.map((block) => block.response).join(", ");
    return `${item.ref} ${args} responses=> { ${responses} }`;
  }
  return `${item.ref} ${args}`;
}

function printControlCapabilities(control: ControlCapabilitiesNode): string {
  const body: string[] = [];
  if (control.commands.length > 0) {
    body.push(`    fireable commands : ${control.commands.join(", ")}`);
  }
  if (control.events.length > 0) {
    body.push(`    receivable events : ${control.events.join(", ")}`);
  }
  if (control.alarms.length > 0) {
    body.push(`    raised alarms : ${control.alarms.join(", ")}`);
  }
  if (control.dataPoints.length > 0) {
    body.push(`    subscribable DataPoints : ${control.dataPoints.join(", ")}`);
  }
  return `  providesControlCapabilities {\n${body.join("\n")}\n  }`;
}

function printCapabilitiesOutcome(outcome: CapabilitiesOutcomeNode): string {
  const body: string[] = [];
  if (outcome.responses.length > 0) {
    body.push(`    receivable responses ${outcome.responses.join(", ")}`);
  }
  if (outcome.events.length > 0) {
    body.push(`    receivable events ${outcome.events.join(", ")}`);
  }
  if (outcome.alarms.length > 0) {
    body.push(`    receivable alarms ${outcome.alarms.join(", ")}`);
  }
  if (outcome.dataPoints.length > 0) {
    body.push(`    receivable dataPoints ${outcome.dataPoints.join(", ")}`);
  }
  return `  providesOutcomes {\n${body.join("\n")}\n  }`;
}

function formatPrimitive(value: PrimitiveValue): string {
  switch (value.kind) {
    case "int":
    case "float":
      return String(value.value);
    case "string":
      return `"${value.value}"`;
    case "bool":
      return value.value ? "true" : "false";
    case "date":
      return `${value.day}/${value.month}/${value.year}`;
    case "array":
      return `[ ${value.values.map(formatPrimitive).join(", ")} ]`;
    case "object":
      return value.value;
  }
}
