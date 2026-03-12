import { mkdir } from "node:fs/promises";

export async function buildAssets(options: { minify: boolean }): Promise<void> {
  await mkdir("public", { recursive: true });

  const result = await Bun.build({
    entrypoints: ["src/client/main.ts"],
    write: false,
    target: "browser",
    minify: options.minify,
    sourcemap: "none",
  });

  if (!result.success) {
    const details = result.logs.map((log) => log.message).join("\n");
    throw new Error(details || "Client build failed.");
  }

  const entryOutput = result.outputs.find((output) => output.kind === "entry-point");
  if (!entryOutput) {
    throw new Error("Client build did not produce an entry output.");
  }

  await Bun.write("public/app.js", entryOutput);

  const tailwind = Bun.spawn(
    [
      `${process.cwd()}/node_modules/.bin/tailwindcss`,
      "-i",
      "src/client/styles.css",
      "-o",
      "public/app.css",
      ...(options.minify ? ["--minify"] : []),
    ],
    {
      cwd: process.cwd(),
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const exitCode = await tailwind.exited;
  if (exitCode !== 0) {
    const stderr = await new Response(tailwind.stderr).text();
    throw new Error(stderr || "Tailwind build failed.");
  }

  await Bun.write("public/index.html", Bun.file("src/client/index.html"));
}
