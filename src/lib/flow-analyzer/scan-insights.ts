import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import type {CliCommandExecutor, CommandOutput} from '../cli-commands';
import type {EngineInsight, ScanResults} from '../code-analyzer';
import type {Display} from '../display';
import type {Logger} from '../logger';

export const FLOW_ANALYZER_ENGINE = 'flow-analyzer';
const NO_TARGET_ORG_MARKER = '[FLOW_ANALYZER_NO_TARGET_ORG]';
const INVALID_TARGET_ORG_MARKER = '[FLOW_ANALYZER_INVALID_TARGET_ORG]';

export function extractFlowAnalyzerOrgInsight(results: ScanResults): ScanResults {
    const orgError = results.violations.find(violation =>
        violation.engine === FLOW_ANALYZER_ENGINE && violation.rule === 'UninstantiableEngineError'
        && (isNoTargetOrg(violation.message) || isInvalidTargetOrg(violation.message)));
    if (!orgError) {
        return results;
    }
    return {
        ...results,
        violations: results.violations.filter(violation => violation !== orgError),
        insights: {
            ...results.insights,
            [FLOW_ANALYZER_ENGINE]: {
                status: 'skipped',
                error: {
                    code: isNoTargetOrg(orgError.message) ? 'NO_ORG_CONNECTION' : 'INVALID_TARGET_ORG',
                    message: orgError.message,
                    remediation: 'sf config set target-org=<alias-or-username>'
                }
            }
        }
    };
}

function isNoTargetOrg(message: string): boolean {
    // Older Flow Analyzer builds prefix the message with a marker; newer builds don't.
    return message.includes(NO_TARGET_ORG_MARKER) || message.includes('skipped Flow Analyzer because no target org is set');
}

function isInvalidTargetOrg(message: string): boolean {
    // Older Flow Analyzer builds use a marker or the "isn't authenticated" wording; newer builds use "isn't authorized".
    return message.includes(INVALID_TARGET_ORG_MARKER)
        || /The org '[^'\r\n]+' isn't authenticated or doesn't exist\./.test(message)
        || message.includes("doesn't exist or isn't authorized");
}

async function hasExplicitFlowAnalyzerOrgConfig(cwd?: string): Promise<boolean> {
    if (!cwd) return false;
    try {
        const configPath = path.join(cwd, 'code-analyzer.yml');
        const config = await fs.readFile(configPath, 'utf-8');
        // Match: engines.flow-analyzer.target_org: <value>
        return /engines\s*:\s*[\s\S]*?flow-analyzer\s*:\s*[\s\S]*?target_org\s*:/m.test(config);
    } catch {
        return false;
    }
}

export async function showFlowAnalyzerInsight(insight: EngineInsight | undefined, display: Display, logger: Logger,
                                        cli: CliCommandExecutor, cwd?: string): Promise<void> {
    if (insight?.status !== 'skipped' || !insight.error) {
        return;
    }
    const {code, message} = insight.error;
    if (code === 'NO_ORG_CONNECTION' || code === 'INVALID_TARGET_ORG') {
        logger.log(message);
        const reason = code === 'NO_ORG_CONNECTION'
            ? 'Flow Analyzer was skipped because no target org is configured.'
            : 'Flow Analyzer could not authenticate the configured target org. Choose a different org or sign in again.';

        const hasYamlOrg = await hasExplicitFlowAnalyzerOrgConfig(cwd);

        if (hasYamlOrg) {
            const yamlPath = cwd ? path.join(cwd, 'code-analyzer.yml') : 'code-analyzer.yml';
            display.displayInfo(
                'An explicit org is configured in code-analyzer.yml (engines.flow-analyzer.target_org). ' +
                'Update that value to a valid org, or remove it to use the CLI default.',
                {
                    text: 'Open code-analyzer.yml',
                    callback: () => {
                        void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(yamlPath));
                    }
                }
            );
        } else {
            display.displayInfo(reason, {
                text: 'Connect Org',
                callback: () => {
                    void connectOrg(cli, display, cwd).catch(err => {
                        display.displayError(`Could not connect an org for Flow Analyzer. ${String(err)}`);
                    });
                }
            });
        }
    } else if (code === 'FLOW_ANALYZER_UNAVAILABLE') {
        display.displayWarning(`Flow Analyzer was skipped. ${message}`);
    }
}

type AuthenticatedOrg = {alias?: string; username?: string};

async function connectOrg(cli: CliCommandExecutor, display: Display, cwd?: string): Promise<void> {
    const listed = await cli.exec('sf', ['org', 'list', '--json']);
    if (listed.exitCode !== 0) {
        throw new Error(listed.stderr || listed.stdout);
    }
    const {result} = JSON.parse(listed.stdout) as {
        result?: {nonScratchOrgs?: AuthenticatedOrg[]; scratchOrgs?: AuthenticatedOrg[]}
    };
    const orgs = [...(result?.nonScratchOrgs ?? []), ...(result?.scratchOrgs ?? [])];
    const items = orgs.flatMap(({alias, username}) => {
        const org = alias || username;
        return org ? [{label: org, description: alias ? username : undefined}] : [];
    });
    if (items.length === 0) {
        loginToDefaultOrg(cwd);
        return;
    }
    const selected = await vscode.window.showQuickPick([...items, {label: 'Sign in to a Salesforce org', login: true}], {
        title: 'Connect Salesforce Org for Flow Analyzer',
        placeHolder: 'Select an org to set as the default target-org'
    });
    if (!selected) {
        return;
    }
    if ('login' in selected) {
        loginToDefaultOrg(cwd);
        return;
    }

    const args = ['config', 'set', `target-org=${selected.label}`, '--json'];
    let saved: CommandOutput = await cli.exec('sf', args, {cwd});
    if (saved.exitCode !== 0 && /"name"\s*:\s*"InvalidProjectWorkspaceError"/.test(saved.stdout || saved.stderr)) {
        saved = await cli.exec('sf', [...args, '--global'], {cwd});
    }
    if (saved.exitCode !== 0) {
        throw new Error(saved.stderr || saved.stdout);
    }
    display.displayInfo(`Default target-org set to '${selected.label}'. Re-run the scan to use Flow Analyzer.`);
}

function loginToDefaultOrg(cwd?: string): void {
    const terminal = vscode.window.createTerminal({name: 'Salesforce Org Login', cwd: cwd ?? process.cwd()});
    terminal.show();
    terminal.sendText('sf org login web --set-default');
}
