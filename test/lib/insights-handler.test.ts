import * as vscode from "vscode";
import * as fs from 'node:fs/promises';
import {InsightsHandler} from "../../src/lib/insights-handler";
import {EngineInsight} from "../../src/lib/code-analyzer";
import {SpyDisplay, SpyLogger, SpyWindowManager, StubSpyCliCommandExecutor} from "../stubs";
import {messages} from "../../src/lib/messages";
import {ExternalServiceProvider} from "../../src/lib/external-services/external-service-provider";
import {CliCommandExecutor, CommandOutput} from "../../src/lib/cli-commands";
import * as semver from "semver";

jest.mock('node:fs/promises');

class StubExternalServiceProvider {
    isOrgConnectionServiceAvailableReturnValue: boolean = true;

    async isOrgConnectionServiceAvailable(): Promise<boolean> {
        return this.isOrgConnectionServiceAvailableReturnValue;
    }
}

class StubCliCommandExecutor implements CliCommandExecutor {
    execHistory: {command: string; args: string[]}[] = [];
    execReturnValue: CommandOutput = {stdout: '', stderr: '', exitCode: 0};

    async isSfInstalled(): Promise<boolean> {
        return true;
    }

    async getSfCliPluginVersion(_pluginName: string): Promise<semver.SemVer | undefined> {
        return undefined;
    }

    async exec(command: string, args: string[]): Promise<CommandOutput> {
        this.execHistory.push({command, args});
        return this.execReturnValue;
    }
}

describe('Tests for InsightsHandler', () => {
    let display: SpyDisplay;
    let logger: SpyLogger;
    let externalServiceProvider: StubExternalServiceProvider;
    let windowManager: SpyWindowManager;
    let cliCommandExecutor: StubCliCommandExecutor;
    let insightsHandler: InsightsHandler;
    let retriggerScanCallCount: number;
    let retriggerScan: () => void;

    beforeEach(() => {
        display = new SpyDisplay();
        logger = new SpyLogger();
        externalServiceProvider = new StubExternalServiceProvider();
        windowManager = new SpyWindowManager();
        cliCommandExecutor = new StubCliCommandExecutor();
        insightsHandler = new InsightsHandler(
            display, logger,
            externalServiceProvider as unknown as ExternalServiceProvider,
            windowManager,
            cliCommandExecutor
        );
        retriggerScanCallCount = 0;
        retriggerScan = () => { retriggerScanCallCount++; };
    });

    it('When insights is undefined, then no banner is shown', () => {
        insightsHandler.handleInsights(undefined, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(0);
    });

    it('When insights has no apexguru key, then no banner is shown', () => {
        const insights: Record<string, EngineInsight> = {
            pmd: {status: 'completed'}
        };
        insightsHandler.handleInsights(insights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(0);
    });

    it('When apexguru status is completed, then no banner is shown', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {status: 'completed'}
        };
        insightsHandler.handleInsights(insights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(0);
    });

    it('When apexguru status is skipped with NO_ORG_CONNECTION, then info banner is shown with Connect Org button', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'NO_ORG_CONNECTION',
                    message: 'No org connected',
                    remediation: 'sf org login web'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);

        expect(display.displayInfoCallHistory).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].msg).toContain('no org is connected');
        expect(display.displayInfoCallHistory[0].buttons).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].buttons[0].text).toEqual(messages.insights.buttons.connectOrg);
    });

    it('When apexguru status is skipped with INVALID_SESSION, then info banner is shown with Connect Org button', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'INVALID_SESSION',
                    message: 'ApexGuru skipped the scan because your org session is invalid or expired.',
                    remediation: ''
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);

        expect(display.displayInfoCallHistory).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].msg).toContain('Invalid Session ID');
        expect(display.displayInfoCallHistory[0].buttons).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].buttons[0].text).toEqual(messages.insights.buttons.connectOrg);
    });

    it('INVALID_SESSION is shown once per session (non-intrusive)', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'INVALID_SESSION',
                    message: 'Session invalid',
                    remediation: ''
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1);

        insightsHandler.handleInsights(insights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1); // Still 1, suppressed
    });

    it('When apexguru status is skipped with API_UNAVAILABLE, then info banner is shown with Retry Scan and Details buttons', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'API_UNAVAILABLE',
                    message: 'Service temporarily down',
                    remediation: 'Try again later'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);

        expect(display.displayInfoCallHistory).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].msg).toContain('service is temporarily unavailable');
        expect(display.displayInfoCallHistory[0].buttons).toHaveLength(2);
        expect(display.displayInfoCallHistory[0].buttons[0].text).toEqual(messages.insights.buttons.retryScan);
        expect(display.displayInfoCallHistory[0].buttons[1].text).toEqual(messages.insights.buttons.details);
    });

    it('When apexguru status is skipped with SCAN_TIMEOUT, then info banner is shown with Retry Scan and Details buttons', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'SCAN_TIMEOUT',
                    message: 'Code Analyzer skipped ApexGuru scan because the workspace scan timed out after 10000 ms.',
                    remediation: ''
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);

        expect(display.displayInfoCallHistory).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].msg).toContain('workspace scan timed out');
        expect(display.displayInfoCallHistory[0].msg).toContain('Increase the timeout setting');
        expect(display.displayInfoCallHistory[0].buttons).toHaveLength(2);
        expect(display.displayInfoCallHistory[0].buttons[0].text).toEqual(messages.insights.buttons.retryScan);
        expect(display.displayInfoCallHistory[0].buttons[1].text).toEqual(messages.insights.buttons.details);
    });

    it('SCAN_TIMEOUT is shown every time (transient error)', () => {
        const timeoutInsights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'SCAN_TIMEOUT',
                    message: 'Workspace scan timed out',
                    remediation: ''
                }
            }
        };

        insightsHandler.handleInsights(timeoutInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1);

        insightsHandler.handleInsights(timeoutInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(2);
    });

    it('SCAN_TIMEOUT Retry Scan button re-triggers the scan', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'SCAN_TIMEOUT',
                    message: 'Workspace scan timed out',
                    remediation: ''
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        display.displayInfoCallHistory[0].buttons[0].callback();

        expect(retriggerScanCallCount).toEqual(1);
    });

    it('When apexguru status is skipped with UNEXPECTED_ERROR, then info banner is shown with View Details and Report Issue buttons', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'UNEXPECTED_ERROR',
                    message: 'Something went wrong',
                    remediation: 'Contact support'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);

        expect(display.displayInfoCallHistory).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].msg).toContain('unexpected error');
        expect(display.displayInfoCallHistory[0].buttons).toHaveLength(2);
        expect(display.displayInfoCallHistory[0].buttons[0].text).toEqual(messages.insights.buttons.viewDetails);
        expect(display.displayInfoCallHistory[0].buttons[1].text).toEqual(messages.insights.buttons.reportIssue);
    });

    it('NO_ORG_CONNECTION is shown once per session (non-intrusive)', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'NO_ORG_CONNECTION',
                    message: 'No org connected',
                    remediation: 'sf org login web'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1);

        insightsHandler.handleInsights(insights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1); // Still 1, suppressed
    });

    it('API_UNAVAILABLE is shown every time (transient error)', () => {
        const apiInsights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'API_UNAVAILABLE',
                    message: 'Service down',
                    remediation: 'Retry later'
                }
            }
        };

        insightsHandler.handleInsights(apiInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1);

        // API_UNAVAILABLE shows again (not suppressed)
        insightsHandler.handleInsights(apiInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(2);

        // And again
        insightsHandler.handleInsights(apiInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(3);
    });

    it('UNEXPECTED_ERROR is shown every time', () => {
        const unexpectedInsights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'UNEXPECTED_ERROR',
                    message: 'Something went wrong',
                    remediation: 'Check logs'
                }
            }
        };

        insightsHandler.handleInsights(unexpectedInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1);

        // UNEXPECTED_ERROR shows again (not suppressed)
        insightsHandler.handleInsights(unexpectedInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(2);
    });

    it('NO_ORG_CONNECTION suppression does not affect other error codes', () => {
        const noOrgInsights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'NO_ORG_CONNECTION',
                    message: 'No org',
                    remediation: 'sf org login web'
                }
            }
        };
        const apiInsights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'API_UNAVAILABLE',
                    message: 'Service down',
                    remediation: 'Retry later'
                }
            }
        };

        // Show NO_ORG_CONNECTION once
        insightsHandler.handleInsights(noOrgInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1);

        // NO_ORG_CONNECTION suppressed
        insightsHandler.handleInsights(noOrgInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(1);

        // API_UNAVAILABLE still shows
        insightsHandler.handleInsights(apiInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(2);

        // API_UNAVAILABLE shows again
        insightsHandler.handleInsights(apiInsights, retriggerScan);
        expect(display.displayInfoCallHistory).toHaveLength(3);
    });

    it('Connect Org button opens terminal with sf org login web when no orgs are authenticated', async () => {
        // sf org list returns no orgs
        cliCommandExecutor.execReturnValue = {
            stdout: JSON.stringify({result: {nonScratchOrgs: [], scratchOrgs: []}}),
            stderr: '',
            exitCode: 0
        };

        const mockTerminal = {show: jest.fn(), sendText: jest.fn()};
        (vscode.window.createTerminal as jest.Mock).mockReturnValue(mockTerminal);

        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'NO_ORG_CONNECTION',
                    message: 'No org',
                    remediation: 'sf org login web'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        display.displayInfoCallHistory[0].buttons[0].callback();

        // Allow the async promise to resolve
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(vscode.window.createTerminal).toHaveBeenCalledWith('Salesforce Org Login');
        expect(mockTerminal.show).toHaveBeenCalled();
        expect(mockTerminal.sendText).toHaveBeenCalledWith('sf org login web');
    });

    it('Connect Org button shows QuickPick when orgs are already authenticated', async () => {
        // sf org list returns some orgs
        cliCommandExecutor.execReturnValue = {
            stdout: JSON.stringify({
                result: {
                    nonScratchOrgs: [
                        {alias: 'myOrg', username: 'user@example.com', isDefaultUsername: false}
                    ],
                    scratchOrgs: []
                }
            }),
            stderr: '',
            exitCode: 0
        };

        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'NO_ORG_CONNECTION',
                    message: 'No org',
                    remediation: 'sf org login web'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        display.displayInfoCallHistory[0].buttons[0].callback();

        // Allow the async promise to resolve
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(vscode.window.showQuickPick).toHaveBeenCalled();
    });

    it('Connect Org button sets target-org when user selects an org from QuickPick', async () => {
        // sf org list returns some orgs
        cliCommandExecutor.execReturnValue = {
            stdout: JSON.stringify({
                result: {
                    nonScratchOrgs: [
                        {alias: 'myOrg', username: 'user@example.com', isDefaultUsername: false}
                    ],
                    scratchOrgs: []
                }
            }),
            stderr: '',
            exitCode: 0
        };

        // Mock showQuickPick to simulate user selection
        (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce({
            label: 'myOrg',
            description: 'user@example.com',
            orgAlias: 'myOrg'
        });

        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'NO_ORG_CONNECTION',
                    message: 'No org',
                    remediation: 'sf org login web'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        display.displayInfoCallHistory[0].buttons[0].callback();

        // Allow the async promises to resolve
        await new Promise(resolve => setTimeout(resolve, 10));

        // Verify sf config set was called
        const configSetCall = cliCommandExecutor.execHistory.find(
            call => call.args.includes('config') && call.args.includes('set')
        );
        expect(configSetCall).toBeDefined();
        expect(configSetCall.args).toContain('target-org=myOrg');

        // Verify the user sees confirmation that the target-org was set
        expect(display.displayInfoCallHistory[1].msg).toEqual(messages.insights.orgSetSuccess('myOrg'));
    });

    it('Retry Scan button re-triggers the scan', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'API_UNAVAILABLE',
                    message: 'Service down',
                    remediation: 'Retry later'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        display.displayInfoCallHistory[0].buttons[0].callback();

        expect(retriggerScanCallCount).toEqual(1);
    });

    it('View Details button shows log output window', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'UNEXPECTED_ERROR',
                    message: 'Something went wrong',
                    remediation: 'Contact support'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        display.displayInfoCallHistory[0].buttons[0].callback();

        expect(windowManager.showLogOutputWindowCallCount).toEqual(1);
    });

    it('When apexguru insight has analysisMode without a skip error, then handler shows no banner (analysis mode is embedded in scan-complete message elsewhere)', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {status: 'completed', analysisMode: 'full'}
        };

        insightsHandler.handleInsights(insights, retriggerScan);

        expect(display.displayInfoCallHistory).toHaveLength(0);
    });

    it('Report Issue button opens issues URL', () => {
        const insights: Record<string, EngineInsight> = {
            apexguru: {
                status: 'skipped',
                error: {
                    code: 'UNEXPECTED_ERROR',
                    message: 'Something went wrong',
                    remediation: 'Contact support'
                }
            }
        };

        insightsHandler.handleInsights(insights, retriggerScan);
        display.displayInfoCallHistory[0].buttons[1].callback();

        expect(windowManager.showExternalUrlCallHistory).toHaveLength(1);
        expect(windowManager.showExternalUrlCallHistory[0].url).toContain('github.com/forcedotcom/sfdx-code-analyzer-vscode/issues');
    });
});

describe('Tests for InsightsHandler Flow Analyzer insights', () => {
    let display: SpyDisplay;
    let logger: SpyLogger;
    let cli: StubSpyCliCommandExecutor;
    let handler: InsightsHandler;
    const retrigger = () => {};

    const flowInsight = (code: string): Record<string, EngineInsight> => ({
        'flow-analyzer': {
            status: 'skipped',
            error: {code: code as never, message: `flow ${code}`, remediation: ''}
        }
    });
    const apexguruNoOrg: Record<string, EngineInsight> = {
        apexguru: {status: 'skipped', error: {code: 'NO_ORG_CONNECTION', message: 'no org', remediation: ''}}
    };

    beforeEach(() => {
        jest.resetAllMocks();
        (fs.readFile as jest.Mock).mockRejectedValue(new Error('File not found'));
        display = new SpyDisplay();
        logger = new SpyLogger();
        cli = new StubSpyCliCommandExecutor();
        handler = new InsightsHandler(display, logger, {} as unknown as ExternalServiceProvider, new SpyWindowManager(), cli);
    });

    it('NO_ORG_CONNECTION from Flow Analyzer is shown once per session', async () => {
        handler.handleInsights(flowInsight('NO_ORG_CONNECTION'), retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].msg).toContain('Flow Analyzer was skipped because no target org');
        handler.handleInsights(flowInsight('NO_ORG_CONNECTION'), retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(1);
    });

    it('INVALID_TARGET_ORG from Flow Analyzer is shown once per session', async () => {
        handler.handleInsights(flowInsight('INVALID_TARGET_ORG'), retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(1);
        expect(display.displayInfoCallHistory[0].msg).toContain('could not authenticate');
        handler.handleInsights(flowInsight('INVALID_TARGET_ORG'), retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(1);
    });

    it('NO_ORG_CONNECTION and INVALID_TARGET_ORG are suppressed independently', async () => {
        handler.handleInsights(flowInsight('NO_ORG_CONNECTION'), retrigger);
        handler.handleInsights(flowInsight('INVALID_TARGET_ORG'), retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(2);
    });

    it('FLOW_ANALYZER_UNAVAILABLE is shown every time (transient)', () => {
        for (let i = 1; i <= 3; i++) {
            handler.handleInsights(flowInsight('FLOW_ANALYZER_UNAVAILABLE'), retrigger);
            expect(display.displayWarningCallHistory).toHaveLength(i);
        }
        expect(display.displayWarningCallHistory[0].msg).toBe('Flow Analyzer was skipped. flow FLOW_ANALYZER_UNAVAILABLE');
    });

    it('Flow Analyzer and ApexGuru NO_ORG_CONNECTION suppression are tracked separately', async () => {
        const both = {...flowInsight('NO_ORG_CONNECTION'), ...apexguruNoOrg};
        handler.handleInsights(both, retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(2);
        handler.handleInsights(both, retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(2);

        // A fresh handler: ApexGuru shown first must not suppress Flow Analyzer
        const fresh = new InsightsHandler(display, logger, {} as unknown as ExternalServiceProvider, new SpyWindowManager(), cli);
        display.displayInfoCallHistory.length = 0;
        fresh.handleInsights(apexguruNoOrg, retrigger);
        fresh.handleInsights(flowInsight('NO_ORG_CONNECTION'), retrigger);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(display.displayInfoCallHistory).toHaveLength(2);
    });

    it('Flow Analyzer cwd is passed through to the Connect Org flow', async () => {
        cli.execReturnValueCallback = (_c, args) => args[0] === 'org'
            ? {exitCode: 0, stderr: '', stdout: JSON.stringify({result: {nonScratchOrgs: [{alias: 'myOrg'}]}})}
            : {exitCode: 0, stderr: '', stdout: ''};
        (vscode.window.showQuickPick as jest.Mock).mockResolvedValueOnce({label: 'myOrg'});

        handler.handleInsights(flowInsight('NO_ORG_CONNECTION'), retrigger, '/my/workspace');
        await new Promise<void>(resolve => setImmediate(resolve));  // Wait for async showFlowAnalyzerInsight
        display.displayInfoCallHistory[0].buttons[0].callback();
        await new Promise<void>(resolve => setImmediate(resolve));

        const configCall = cli.execCallHistory.find(c => c.args[0] === 'config');
        expect(configCall?.options).toEqual({cwd: '/my/workspace'});
    });

    it('Flow Analyzer cwd is used for the login terminal when no orgs exist', async () => {
        cli.execReturnValue = {exitCode: 0, stderr: '', stdout: '{}'};
        const terminal = {show: jest.fn(), sendText: jest.fn()};
        (vscode.window.createTerminal as jest.Mock).mockReturnValueOnce(terminal);

        handler.handleInsights(flowInsight('INVALID_TARGET_ORG'), retrigger, '/my/workspace');
        await new Promise<void>(resolve => setImmediate(resolve));  // Wait for async showFlowAnalyzerInsight
        display.displayInfoCallHistory[0].buttons[0].callback();
        await new Promise<void>(resolve => setImmediate(resolve));

        expect(vscode.window.createTerminal).toHaveBeenLastCalledWith({name: 'Salesforce Org Login', cwd: '/my/workspace'});
        expect(terminal.sendText).toHaveBeenCalledWith('sf org login web --set-default');
    });

    it('Undefined insights cause no Flow Analyzer handling', () => {
        handler.handleInsights(undefined, retrigger);
        expect(display.displayInfoCallHistory).toHaveLength(0);
        expect(display.displayWarningCallHistory).toHaveLength(0);
    });

    it('Completed Flow Analyzer insight causes no handling', () => {
        handler.handleInsights({'flow-analyzer': {status: 'completed'}}, retrigger);
        expect(display.displayInfoCallHistory).toHaveLength(0);
        expect(display.displayWarningCallHistory).toHaveLength(0);
    });

    it('Skipped Flow Analyzer insight without an error causes no handling', () => {
        handler.handleInsights({'flow-analyzer': {status: 'skipped'}}, retrigger);
        expect(display.displayInfoCallHistory).toHaveLength(0);
        expect(display.displayWarningCallHistory).toHaveLength(0);
    });

    it('Unrecognized Flow Analyzer error code does not crash and shows nothing', () => {
        expect(() => handler.handleInsights(flowInsight('SOMETHING_ELSE'), retrigger)).not.toThrow();
        expect(display.displayInfoCallHistory).toHaveLength(0);
        expect(display.displayWarningCallHistory).toHaveLength(0);
    });
});
