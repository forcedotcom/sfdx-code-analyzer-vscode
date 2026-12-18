import {CodeLocation, Violation} from "./diagnostics";
import {SettingsManager} from "./settings";
import {Display} from "./display";
import {messages} from './messages';
import {CliCommandExecutor, CommandOutput} from "./cli-commands";
import * as semver from 'semver';
import {
    ABSOLUTE_MINIMUM_REQUIRED_CODE_ANALYZER_CLI_PLUGIN_VERSION,
    RECOMMENDED_MINIMUM_REQUIRED_CODE_ANALYZER_CLI_PLUGIN_VERSION,
    MINIMUM_REQUIRED_CODE_ANALYZER_CLI_PLUGIN_VERSION_FOR_FIXES_AND_SUGGESTIONS
} from "./constants";
import {FileHandler, FileHandlerImpl} from "./fs-utils";
import {Workspace} from "./workspace";
import * as vscode from "vscode";
import * as fs from 'node:fs';
import * as path from 'node:path';
import {extractFlowAnalyzerOrgInsight} from './flow-analyzer/scan-insights';
import {resolveFlowAnalyzerScanOptions} from './flow-analyzer/config-file';

type ResultsJson = {
    runDir: string;
    violations: Violation[];
    insights?: Record<string, EngineInsight>;
};

export type EngineInsight = {
    status: 'completed' | 'skipped';
    analysisMode?: string;
    error?: {
        code: string;
        message: string;
        remediation: string;
    };
};

export type ScanResults = {
    violations: Violation[];
    insights?: Record<string, EngineInsight>;
    flowAnalyzerCwd?: string;
};

type RulesJson = {
    rules: RuleDescription[];
}

type RuleDescription = {
    name: string,
    description: string,
    engine: string,
    severity: number,
    tags: string[],
    resources: string[]
}

export interface CodeAnalyzer {
    validateEnvironment(): Promise<void>;
    scan(workspace: Workspace): Promise<ScanResults>;
    getVersion(): Promise<string>;
    getRuleDescriptionFor(engineName: string, ruleName: string): Promise<string>;
}

export class CodeAnalyzerImpl implements CodeAnalyzer {
    private readonly cliCommandExecutor: CliCommandExecutor;
    private readonly settingsManager: SettingsManager;
    private readonly display: Display;
    private readonly fileHandler: FileHandler;

    private cliIsInstalled: boolean = false;
    private version?: semver.SemVer;
    private supportsFixesAndSuggestions: boolean = false;
    private ruleDescriptionMap?: Map<string, string>;

    constructor(cliCommandExecutor: CliCommandExecutor, settingsManager: SettingsManager, display: Display,
                fileHandler: FileHandler = new FileHandlerImpl()) {
        this.cliCommandExecutor = cliCommandExecutor;
        this.settingsManager = settingsManager;
        this.display = display;
        this.fileHandler = fileHandler;
    }

    async validateEnvironment(): Promise<void> {
        if (!this.cliIsInstalled) {
            if (!(await this.cliCommandExecutor.isSfInstalled())) {
                throw new Error(messages.error.sfMissing);
            }
            this.cliIsInstalled = true;
        }
        await this.validatePlugin();
    }

    private async validatePlugin(): Promise<void> {
        if (this.version !== undefined) {
            return; // Already validated
        }
        const absMinVersion: semver.SemVer = new semver.SemVer(ABSOLUTE_MINIMUM_REQUIRED_CODE_ANALYZER_CLI_PLUGIN_VERSION);
        const recommendedMinVersion: semver.SemVer = new semver.SemVer(RECOMMENDED_MINIMUM_REQUIRED_CODE_ANALYZER_CLI_PLUGIN_VERSION);
        const installedVersion: semver.SemVer | undefined = await this.cliCommandExecutor.getSfCliPluginVersion('code-analyzer');
        if (!installedVersion) {
            throw new Error(messages.codeAnalyzer.codeAnalyzerMissing + '\n'
                + messages.codeAnalyzer.installLatestVersion);
        } else if (semver.lt(installedVersion, absMinVersion)) {
            throw new Error(messages.codeAnalyzer.doesNotMeetMinVersion(installedVersion.toString(), recommendedMinVersion.toString()) + '\n'
                + messages.codeAnalyzer.installLatestVersion);
        } else if (semver.lt(installedVersion, recommendedMinVersion)) {
            this.display.displayWarning(messages.codeAnalyzer.usingOlderVersion(installedVersion.toString(), recommendedMinVersion.toString()) + '\n'
                + messages.codeAnalyzer.installLatestVersion);
        }
        this.version = installedVersion;

        // Check if CLI supports fixes and suggestions flags (available in 5.12.0+)
        const fixesAndSuggestionsMinVersion: semver.SemVer = new semver.SemVer(MINIMUM_REQUIRED_CODE_ANALYZER_CLI_PLUGIN_VERSION_FOR_FIXES_AND_SUGGESTIONS);
        if (semver.gte(installedVersion, fixesAndSuggestionsMinVersion)) {
            this.supportsFixesAndSuggestions = true;
        }
    }

    public async getVersion(): Promise<string> {
        await this.validateEnvironment();
        return this.version?.toString() || 'unknown';
    }

    public async getRuleDescriptionFor(engineName: string, ruleName: string): Promise<string> {
        await this.validateEnvironment();
        return (await this.getRuleDescriptionMap()).get(`${engineName}:${ruleName}`) || '';
    }

    private async getRuleDescriptionMap(): Promise<Map<string, string>> {
        if (this.ruleDescriptionMap === undefined) {
            if (this.version && semver.gte(this.version, '5.0.0-beta.3')) {
                this.ruleDescriptionMap = await this.createRuleDescriptionMap();
            } else {
                this.ruleDescriptionMap = new Map();
            }
        }
        return this.ruleDescriptionMap;
    }

    public async scan(workspace: Workspace): Promise<ScanResults> {
        await this.validateEnvironment();

        const ruleSelector: string = this.settingsManager.getCodeAnalyzerRuleSelectors();
        const {configFile, cwd} = await resolveFlowAnalyzerScanOptions(
            this.settingsManager.getCodeAnalyzerConfigFile(), ruleSelector, workspace, this.fileHandler);

        const args: string[] = ['code-analyzer', 'run'];

        if (this.version && semver.gte(this.version, '5.0.0')) {
            workspace.getRawWorkspacePaths().forEach(p => args.push('-w', p));
            workspace.getRawTargetPaths().forEach(p => args.push('-t', p));
        } else {
            // Before 5.0.0 the --target flag did not exist, so we just make the workspace equal to the target paths
            workspace.getRawTargetPaths().forEach(p => args.push('-w', p));
        }

        if (ruleSelector) {
            args.push('-r', ruleSelector);
        }
        if (configFile) {
            args.push('-c', configFile);
        }

        // Add flags only if CLI supports them (>= 5.12.0) and settings are enabled
        if (this.supportsFixesAndSuggestions) {
            if (this.settingsManager.getIncludeFixes()) {
                args.push('--include-fixes');
            }
            if (this.settingsManager.getIncludeSuggestions()) {
                args.push('--include-suggestions');
            }
        }

        const outputFile: string = await this.fileHandler.createTempFile('.json');
        args.push('-f', outputFile);

        const commandOutput: CommandOutput = await this.cliCommandExecutor.exec('sf', args, {cwd, logLevel: vscode.LogLevel.Debug});
        if (commandOutput.exitCode !== 0) {
            throw new Error(commandOutput.stderr);
        }

        const resultsJsonStr: string = await fs.promises.readFile(outputFile, 'utf-8');
        const resultsJson: ResultsJson = JSON.parse(resultsJsonStr) as ResultsJson;
        return extractFlowAnalyzerOrgInsight({
            violations: this.processResults(resultsJson),
            insights: resultsJson.insights,
            flowAnalyzerCwd: cwd
        });
    }

    private processResults(resultsJson: ResultsJson): Violation[] {
        const processedViolations: Violation[] = [];
        for (const violation of resultsJson.violations) {
            for (const location of violation.locations) {
                this.makeLocationFileAbsolute(location, resultsJson.runDir);
            }
            for (const fix of violation.fixes ?? []) {
                this.makeLocationFileAbsolute(fix.location, resultsJson.runDir);
            }
            for (const suggestion of violation.suggestions ?? []) {
                this.makeLocationFileAbsolute(suggestion.location, resultsJson.runDir);
            }
            processedViolations.push(violation);
        }
        return processedViolations;
    }

    private makeLocationFileAbsolute(location: CodeLocation, runDir: string): void {
        // Only process if we have both a file location and a valid runDir
        if (!location.file || !runDir) {
            return;
        }

        // Check if the file path is not already absolute (case-insensitive comparison for cross-platform)
        if (path.resolve(location.file).toLowerCase() !== location.file.toLowerCase()) {
            location.file = path.join(runDir, location.file);
        }
    }


    private async createRuleDescriptionMap(): Promise<Map<string, string>> {
        const outputFile: string = await this.fileHandler.createTempFile('.json');
        const commandOutput: CommandOutput = await this.cliCommandExecutor.exec('sf', ['code-analyzer', 'rules', '-r', 'all', '-f', outputFile]);
        if (commandOutput.exitCode !== 0) {
            throw new Error(commandOutput.stderr);
        }
        const rulesJsonStr: string = await fs.promises.readFile(outputFile, 'utf-8');
        const rulesOutput: RulesJson = JSON.parse(rulesJsonStr) as RulesJson;

        const ruleDescriptionMap: Map<string, string> = new Map();
        for (const ruleDescription of rulesOutput.rules) {
            ruleDescriptionMap.set(`${ruleDescription.engine}:${ruleDescription.name}`, ruleDescription.description);
        }
        return ruleDescriptionMap;
    }
}
