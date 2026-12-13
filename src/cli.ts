import { runCli } from "./cli-runner.js";

runCli(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
