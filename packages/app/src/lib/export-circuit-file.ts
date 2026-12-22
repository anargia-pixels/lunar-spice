import { runFileAction } from "@lunar-spice/components/lib/file-feedback";
import { toast } from "@lunar-spice/components/ui/toast";
import { exportMultisim } from "@lunar-spice/simulator/multisim/export";
import { createElement } from "react";

import { activeBuffer, useCircuitStore } from "../stores/circuit-store";
import {
  CIRCUIT_EXTENSION,
  exportName,
  MULTISIM_EXTENSION,
} from "./circuit-files";
import { platform } from "./platform";

/**
 * Writes the open circuit, edits included, to a file of the user's choosing, confirming
 * where it went. The saved circuit and its name stay as they are.
 */
export async function exportActiveCircuit() {
  const buffer = activeBuffer(useCircuitStore.getState());

  if (buffer) {
    await exportFile(() => ({
      name: exportName(buffer.title, CIRCUIT_EXTENSION),
      text: buffer.text,
    }));
  }
}

/**
 * Writes the open circuit as a Multisim 14 design. A toast lists the components that have
 * no counterpart there yet and are left out.
 */
export async function exportActiveCircuitToMultisim() {
  const buffer = activeBuffer(useCircuitStore.getState());

  if (!buffer) {
    return;
  }

  let leftOut: readonly string[] = [];

  const isWritten = await exportFile(() => {
    const design = exportMultisim(buffer.text, buffer.title);

    leftOut = design.leftOut;

    return {
      name: exportName(buffer.title, MULTISIM_EXTENSION),
      text: design.text,
    };
  });

  if (isWritten && leftOut.length > 0) {
    toast.add({
      type: "warning",
      title: "Some components were left out",
      description: `The Multisim export does not have these yet: ${leftOut.join(", ")}.`,
    });
  }
}

/** Asks where to write a file and confirms it. Returns whether it was written. */
async function exportFile(create: () => { name: string; text: string }) {
  let isWritten = false;

  await runFileAction(
    async () => {
      const { name, text } = create();
      const destination = await platform().exportCircuitFile(name, text);

      if (destination) {
        isWritten = true;
        toast.add({
          type: "success",
          title: "Circuit exported",
          description: createElement("code", null, destination),
        });
      }
    },
    "Unable to export circuit",
    "The file could not be written.",
  );

  return isWritten;
}
