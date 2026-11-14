import { shallowReactive } from 'vue';
import type { CreatorFeatureController, CreatorFeatureModule } from '../types';
import type { CreatorRuntimeContext } from '../../app/context';
import type { BackendLogEntry, FrontendLogEntry, HostUnsubscribe } from '../../host/api';
import DevLogsViewer from './components/DevLogsViewer.vue';

const DEV_LOGS_FEATURE_ID = 'dev-logs-tools';
const LOG_LIMIT = 500;
// Trimming shifts the whole buffer, so it grows this far past the limit before it is trimmed.
const LOG_TRIM_MARGIN = 100;

/**
 * A live log list for the view, newest first. With console capture on, the host can send thousands of entries in
 * one task: they collect in a plain buffer, and the view gets a new list at most once per frame.
 */
function createLiveLogList<T>(publish: (entries: T[]) => void) {
    const buffer: T[] = [];
    let frame = 0;

    const flush = () => {
        frame = 0;
        publish(buffer.slice(-LOG_LIMIT).reverse());
    };

    return {
        /** Replaces the list with entries in the order they were logged. */
        reset(entries: T[]) {
            cancelAnimationFrame(frame);
            buffer.splice(0, buffer.length, ...entries.slice(-LOG_LIMIT));
            flush();
        },
        add(entry: T) {
            buffer.push(entry);
            if (buffer.length > LOG_LIMIT + LOG_TRIM_MARGIN) {
                buffer.splice(0, buffer.length - LOG_LIMIT);
            }
            frame ||= requestAnimationFrame(flush);
        },
    };
}

export type DevLogsScope = 'frontend' | 'backend' | 'all';

export interface DevLogsFeatureController extends CreatorFeatureController {
    state: {
        frontendLogs: FrontendLogEntry[];
        backendLogs: BackendLogEntry[];
        frontendConsoleCaptureEnabled: boolean;
    };
    setFrontendConsoleCaptureEnabled(enabled: boolean): Promise<void>;
    clearLogs(scope: DevLogsScope): void;
}

function createDevLogsFeatureController(context: CreatorRuntimeContext): DevLogsFeatureController {
    // The lists are replaced, never changed in place, so the entries stay plain objects.
    const state = shallowReactive({
        frontendLogs: [] as FrontendLogEntry[],
        backendLogs: [] as BackendLogEntry[],
        frontendConsoleCaptureEnabled: false,
    });
    const frontendList = createLiveLogList<FrontendLogEntry>((entries) => {
        state.frontendLogs = entries;
    });
    const backendList = createLiveLogList<BackendLogEntry>((entries) => {
        state.backendLogs = entries;
    });

    let unsubscribeFrontend: HostUnsubscribe | null = null;
    let unsubscribeBackend: HostUnsubscribe | null = null;

    return {
        state,
        async activate() {
            const frontendLogs = context.host.api.dev!.frontendLogs!;
            const backendLogs = context.host.api.dev!.backendLogs!;

            state.frontendConsoleCaptureEnabled = await frontendLogs.getConsoleCaptureEnabled();
            frontendList.reset(await frontendLogs.list({ limit: 100 }));
            backendList.reset(await backendLogs.tail({ limit: 100 }));

            unsubscribeFrontend = await frontendLogs.subscribe((entry) => {
                frontendList.add(entry);

                if (entry.level === 'warn' || entry.level === 'error') {
                    const titleKey = entry.level === 'error'
                        ? 'devLogs.bubbleFrontendError' as const
                        : 'devLogs.bubbleFrontendWarn' as const;
                    context.bubbleBus.push({
                        source: 'frontend-log',
                        level: entry.level,
                        title: context.i18n.t(titleKey),
                        message: entry.message,
                        panelTabId: DEV_LOGS_FEATURE_ID,
                    });
                }
            });

            unsubscribeBackend = await backendLogs.subscribe((entry) => {
                backendList.add(entry);

                if (entry.level === 'WARN' || entry.level === 'ERROR') {
                    const titleKey = entry.level === 'ERROR'
                        ? 'devLogs.bubbleBackendError' as const
                        : 'devLogs.bubbleBackendWarn' as const;
                    context.bubbleBus.push({
                        source: 'backend-log',
                        level: entry.level === 'ERROR' ? 'error' : 'warn',
                        title: context.i18n.t(titleKey),
                        message: entry.message,
                        panelTabId: DEV_LOGS_FEATURE_ID,
                    });
                }
            });
        },
        async deactivate() {
            await unsubscribeFrontend?.();
            await unsubscribeBackend?.();
            unsubscribeFrontend = null;
            unsubscribeBackend = null;
        },
        async setFrontendConsoleCaptureEnabled(enabled) {
            const frontendLogs = context.host.api.dev!.frontendLogs!;
            await frontendLogs.setConsoleCaptureEnabled(enabled);
            state.frontendConsoleCaptureEnabled = enabled;
        },
        clearLogs(scope) {
            if (scope === 'frontend' || scope === 'all') {
                frontendList.reset([]);
            }

            if (scope === 'backend' || scope === 'all') {
                backendList.reset([]);
            }
        },
    };
}

export const devLogsFeatureModule: CreatorFeatureModule = {
    id: DEV_LOGS_FEATURE_ID,
    area: 'extension-dev',
    titleKey: 'devLogs.title',
    descriptionKey: 'devLogs.featureDesc',
    order: 30,
    capabilities: ['dev.frontendLogs', 'dev.backendLogs'],
    defaultEnabled: true,
    component: DevLogsViewer,
    createController: createDevLogsFeatureController,
};
