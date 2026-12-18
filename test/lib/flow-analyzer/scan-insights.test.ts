import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import {extractFlowAnalyzerOrgInsight, showFlowAnalyzerInsight} from '../../../src/lib/flow-analyzer/scan-insights';
import type {EngineInsight} from '../../../src/lib/code-analyzer';
import type {Violation} from '../../../src/lib/diagnostics';
import {SpyDisplay, SpyLogger, StubSpyCliCommandExecutor} from '../../stubs';

jest.mock('node:fs/promises');

const missingOrgError: Violation = {
    engine: 'flow-analyzer',
    rule: 'UninstantiableEngineError',
    message: '[FLOW_ANALYZER_NO_TARGET_ORG] Flow Analyzer requires a target org.',
    severity: 1,
    locations: [],
    primaryLocationIndex: 0,
    tags: [],
    resources: []
};
const pmdFinding: Violation = {
    ...missingOrgError,
    engine: 'pmd',
    rule: 'ApexDoc',
    message: 'Missing ApexDoc',
    locations: [{file: 'Example.cls', startLine: 1}]
};

describe('Flow Analyzer scan insights', () => {
    let display: SpyDisplay;
    let logger: SpyLogger;
    let cli: StubSpyCliCommandExecutor;

    beforeEach(() => {
        display = new SpyDisplay();
        logger = new SpyLogger();
        cli = new StubSpyCliCommandExecutor();
    });

    async function clickConnectOrg(error: Violation = missingOrgError): Promise<void> {
        const results = extractFlowAnalyzerOrgInsight({violations: [error]});
        await showFlowAnalyzerInsight(results.insights['flow-analyzer'], display, logger, cli);
        const button = display.displayInfoCallHistory[0].buttons[0];
        expect(button.text).toBe('Connect Org');
        button.callback();
        await new Promise<void>(resolve => setImmediate(resolve));
    }

    it('keeps PMD findings and existing insights when Flow Analyzer has no org', () => {
        const results = extractFlowAnalyzerOrgInsight({
            violations: [pmdFinding, missingOrgError],
            insights: {apexguru: {status: 'completed'}}
        });
        expect(results.violations).toEqual([pmdFinding]);
        expect(results.insights).toMatchObject({
            apexguru: {status: 'completed'},
            'flow-analyzer': {status: 'skipped', error: {code: 'NO_ORG_CONNECTION'}}
        });
    });

    it('keeps other Flow Analyzer engine errors in the scan report', () => {
        const scan = {violations: [{...missingOrgError, message: 'Could not retrieve rules'}]};
        expect(extractFlowAnalyzerOrgInsight(scan)).toBe(scan);
    });

    it('preserves flowAnalyzerCwd when converting org error to insight', () => {
        const results = extractFlowAnalyzerOrgInsight({
            violations: [missingOrgError],
            insights: undefined,
            flowAnalyzerCwd: '/workspace/project1'
        });

        expect(results.flowAnalyzerCwd).toBe('/workspace/project1');
        expect(results.insights?.['flow-analyzer']?.status).toBe('skipped');
        expect(results.insights?.['flow-analyzer']?.error?.code).toBe('NO_ORG_CONNECTION');
        expect(results.violations).toEqual([]);
    });

    it('preserves flowAnalyzerCwd with other insights', () => {
        const results = extractFlowAnalyzerOrgInsight({
            violations: [{...missingOrgError, message: "[FLOW_ANALYZER_INVALID_TARGET_ORG] Invalid org"}],
            insights: {apexguru: {status: 'completed' as const}},
            flowAnalyzerCwd: '/workspace/project2'
        });

        expect(results.flowAnalyzerCwd).toBe('/workspace/project2');
        expect(results.insights?.apexguru?.status).toBe('completed');
        expect(results.insights?.['flow-analyzer']?.status).toBe('skipped');
        expect(results.insights?.['flow-analyzer']?.error?.code).toBe('INVALID_TARGET_ORG');
    });

    it('detects the unmarked no-target-org message from newer engine builds', () => {
        const noOrg = {...missingOrgError, message: "The engine with name 'flow-analyzer' could not be instantiated. " +
            'Code Analyzer skipped Flow Analyzer because no target org is set. To run it, set engines.flow-analyzer.target_org in code-analyzer.yml, or add --target-org <alias> to your command.'};
        const results = extractFlowAnalyzerOrgInsight({violations: [pmdFinding, noOrg]});
        expect(results.violations).toEqual([pmdFinding]);
        expect(results.insights['flow-analyzer']?.error?.code).toBe('NO_ORG_CONNECTION');
    });

    it.each([
        "The org 'devB264' isn't authenticated or doesn't exist.",
        "[FLOW_ANALYZER_INVALID_TARGET_ORG] The org 'devB264' isn't authenticated or doesn't exist.",
        "Error: We couldn't start the flow-analyzer engine. The org\n\n'devB264' doesn't exist or isn't authorized.\n\nTo fix this:"
    ])('offers Connect Org for an invalid org (%s)', async orgMessage => {
        const invalidOrg = {...missingOrgError, message:
            `The engine with name 'flow-analyzer' could not be instantiated. ${orgMessage}`};
        const results = extractFlowAnalyzerOrgInsight({violations: [pmdFinding, invalidOrg]});
        expect(results.violations).toEqual([pmdFinding]);
        expect(results.insights['flow-analyzer']?.error?.code).toBe('INVALID_TARGET_ORG');
        await showFlowAnalyzerInsight(results.insights['flow-analyzer'], display, logger, cli);
        expect(display.displayInfoCallHistory[0].msg).toContain('could not authenticate');
        expect(display.displayInfoCallHistory[0].buttons[0].text).toBe('Connect Org');
    });

    it('shows a warning for a Flow Analyzer execution failure', async () => {
        const insight: EngineInsight = {
            status: 'skipped',
            error: {code: 'FLOW_ANALYZER_UNAVAILABLE', message: 'Service unavailable.', remediation: ''}
        };
        await showFlowAnalyzerInsight(insight, display, logger, cli);
        expect(display.displayWarningCallHistory[0].msg).toBe('Flow Analyzer was skipped. Service unavailable.');
    });

    it.each([false, true])('saves the selected default org (global fallback: %s)', async globalFallback => {
        cli.execReturnValueCallback = (_command, args) => {
            if (args[0] === 'org') {
                return {exitCode: 0, stderr: '', stdout: JSON.stringify({
                    result: {nonScratchOrgs: [{alias: 'picked-org', username: 'example@example.com'}]}
                })};
            }
            if (globalFallback && !args.includes('--global')) {
                return {exitCode: 1, stderr: '', stdout: '{"name":"InvalidProjectWorkspaceError"}'};
            }
            return {exitCode: 0, stderr: '', stdout: ''};
        };
        (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce({label: 'picked-org'});
        await clickConnectOrg();

        const args = ['config', 'set', 'target-org=picked-org', '--json'];
        expect(cli.execCallHistory.map(call => call.args)).toEqual([
            ['org', 'list', '--json'],
            args,
            ...(globalFallback ? [[...args, '--global']] : [])
        ]);
        expect(display.displayInfoCallHistory[1].msg).toContain("Default target-org set to 'picked-org'");
    });

    it('starts a login that sets the default when the CLI has no authenticated orgs', async () => {
        cli.execReturnValue = {exitCode: 0, stdout: '{}', stderr: ''};
        const terminal = {show: jest.fn(), sendText: jest.fn()};
        (vscode.window.createTerminal as jest.Mock).mockReturnValueOnce(terminal);
        await clickConnectOrg();
        expect(terminal.sendText).toHaveBeenCalledWith('sf org login web --set-default');
    });

    it('offers scratch org usernames and leaves config alone if the picker is dismissed', async () => {
        cli.execReturnValue = {
            exitCode: 0,
            stdout: JSON.stringify({result: {scratchOrgs: [{username: 'scratch@example.com'}, {}]}}),
            stderr: ''
        };
        (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce(undefined);
        await clickConnectOrg();
        expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
            [
                {label: 'scratch@example.com', description: undefined},
                {label: 'Sign in to a Salesforce org', login: true}
            ], expect.anything()
        );
        expect(cli.execCallHistory).toHaveLength(1);
    });

    it('can start a fresh login when the CLI still lists an invalid org', async () => {
        cli.execReturnValue = {exitCode: 0, stderr: '', stdout: JSON.stringify({
            result: {nonScratchOrgs: [{alias: 'devB264'}]}
        })};
        const terminal = {show: jest.fn(), sendText: jest.fn()};
        (vscode.window.createTerminal as jest.Mock).mockReturnValueOnce(terminal);
        (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce({label: 'Sign in to a Salesforce org', login: true});
        await clickConnectOrg({...missingOrgError, message: "The org 'devB264' isn't authenticated or doesn't exist."});
        expect(terminal.sendText).toHaveBeenCalledWith('sf org login web --set-default');
        expect(cli.execCallHistory).toHaveLength(1);
    });

    it('surfaces org listing errors', async () => {
        cli.execReturnValue = {exitCode: 1, stdout: '', stderr: 'Unable to list orgs'};
        await clickConnectOrg();
        expect(display.displayErrorCallHistory[0].msg).toContain('Unable to list orgs');
    });

    it('reports a config error without retrying globally when the command fails inside a project', async () => {
        cli.execReturnValueCallback = (_command, args) => args[0] === 'org'
            ? {exitCode: 0, stderr: '', stdout: JSON.stringify({result: {nonScratchOrgs: [{alias: 'picked-org'}]}})}
            : {exitCode: 1, stderr: 'Unable to write config', stdout: ''};
        (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce({label: 'picked-org'});
        await clickConnectOrg();
        expect(cli.execCallHistory).toHaveLength(2);
        expect(display.displayErrorCallHistory[0].msg).toContain('Unable to write config');
    });
    describe('cwd handling', () => {
        const orgList = {exitCode: 0, stderr: '', stdout: JSON.stringify({result: {nonScratchOrgs: [{alias: 'picked-org'}]}})};

        async function clickWithCwd(cwd: string | undefined): Promise<void> {
            const results = extractFlowAnalyzerOrgInsight({violations: [missingOrgError]});
            await showFlowAnalyzerInsight(results.insights['flow-analyzer'], display, logger, cli, cwd);
            display.displayInfoCallHistory[0].buttons[0].callback();
            await new Promise<void>(resolve => setImmediate(resolve));
        }

        it('passes cwd to sf config set (project-level and global fallback)', async () => {
            cli.execReturnValueCallback = (_command, args) => {
                if (args[0] === 'org') {
                    return orgList;
                }
                return args.includes('--global')
                    ? {exitCode: 0, stderr: '', stdout: ''}
                    : {exitCode: 1, stderr: '', stdout: '{"name":"InvalidProjectWorkspaceError"}'};
            };
            (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce({label: 'picked-org'});
            await clickWithCwd('/ws');

            const configCalls = cli.execCallHistory.filter(c => c.args[0] === 'config');
            expect(configCalls).toHaveLength(2);
            expect(configCalls[0].options).toEqual({cwd: '/ws'});
            expect(configCalls[1].args).toContain('--global');
            expect(configCalls[1].options).toEqual({cwd: '/ws'});
        });

        it('works without a cwd', async () => {
            cli.execReturnValueCallback = (_command, args) => args[0] === 'org' ? orgList : {exitCode: 0, stderr: '', stdout: ''};
            (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce({label: 'picked-org'});
            await clickWithCwd(undefined);

            const configCall = cli.execCallHistory.find(c => c.args[0] === 'config');
            expect(configCall?.options).toEqual({cwd: undefined});
            expect(display.displayInfoCallHistory[1].msg).toContain("Default target-org set to 'picked-org'");
        });

        it('uses cwd for the login terminal', async () => {
            cli.execReturnValue = {exitCode: 0, stdout: '{}', stderr: ''};
            (vscode.window.createTerminal as jest.Mock).mockReturnValueOnce({show: jest.fn(), sendText: jest.fn()});
            await clickWithCwd('/ws');
            expect(vscode.window.createTerminal).toHaveBeenLastCalledWith({name: 'Salesforce Org Login', cwd: '/ws'});
        });

        it('falls back to process.cwd() for the login terminal when no cwd is given', async () => {
            cli.execReturnValue = {exitCode: 0, stdout: '{}', stderr: ''};
            (vscode.window.createTerminal as jest.Mock).mockReturnValueOnce({show: jest.fn(), sendText: jest.fn()});
            await clickWithCwd(undefined);
            expect(vscode.window.createTerminal).toHaveBeenLastCalledWith({name: 'Salesforce Org Login', cwd: process.cwd()});
        });
    });

    describe('YAML config detection', () => {
        beforeEach(() => {
            jest.resetAllMocks();
        });

        it('detects explicit flow-analyzer target_org in YAML', async () => {
            const yamlContent = `
engines:
  flow-analyzer:
    target_org: some-org
`;
            (fs.readFile as jest.Mock).mockResolvedValueOnce(yamlContent);

            const insight: EngineInsight = {
                status: 'skipped',
                error: {code: 'NO_ORG_CONNECTION', message: 'No org', remediation: ''}
            };
            const yamlPath = '/test/workspace';
            await showFlowAnalyzerInsight(insight, display, logger, cli, yamlPath);

            // Should show YAML update message, not Connect Org button
            expect(display.displayInfoCallHistory[0].msg).toContain('code-analyzer.yml');
            expect(display.displayInfoCallHistory[0].msg).toContain('engines.flow-analyzer.target_org');
        });

        it('shows Connect Org when YAML file does not exist', async () => {
            (fs.readFile as jest.Mock).mockRejectedValueOnce(new Error('File not found'));

            const insight: EngineInsight = {
                status: 'skipped',
                error: {code: 'INVALID_TARGET_ORG', message: 'Invalid org', remediation: ''}
            };
            const yamlPath = '/test/workspace/no-yaml';
            await showFlowAnalyzerInsight(insight, display, logger, cli, yamlPath);

            // Should show Connect Org button
            const buttons = display.displayInfoCallHistory[0].buttons;
            expect(buttons?.some(b => b.text === 'Connect Org')).toBe(true);
        });

        it('shows Connect Org when YAML has no explicit target_org', async () => {
            const yamlContent = `
engines:
  pmd:
    ruleset: Salesforce
`;
            (fs.readFile as jest.Mock).mockResolvedValueOnce(yamlContent);

            const insight: EngineInsight = {
                status: 'skipped',
                error: {code: 'NO_ORG_CONNECTION', message: 'No org', remediation: ''}
            };
            const yamlPath = '/test/workspace';
            await showFlowAnalyzerInsight(insight, display, logger, cli, yamlPath);

            // Should show Connect Org button
            const buttons = display.displayInfoCallHistory[0].buttons;
            expect(buttons?.some(b => b.text === 'Connect Org')).toBe(true);
        });

        it('shows Connect Org when cwd is undefined', async () => {
            const insight: EngineInsight = {
                status: 'skipped',
                error: {code: 'NO_ORG_CONNECTION', message: 'No org', remediation: ''}
            };
            await showFlowAnalyzerInsight(insight, display, logger, cli, undefined);

            // Should show Connect Org button (can't check YAML without cwd)
            const buttons = display.displayInfoCallHistory[0].buttons;
            expect(buttons?.some(b => b.text === 'Connect Org')).toBe(true);
        });
    });
});
