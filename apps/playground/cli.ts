import { runManagementCLI } from '@klnap/cms-cli'

process.exitCode = await runManagementCLI(process.argv.slice(2))
