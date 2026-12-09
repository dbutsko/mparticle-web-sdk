import mParticle from '../../src/mparticle-instance-manager';
import CookieConsentManager from '../../src/cookieConsentManager';
import { IMParticleWebSDKInstance } from '../../src/mp-instance';
import { WIN_PAGE_PRIVACY_KEY } from '../../src/roktManager';
import { LocalStorageVault } from '../../src/vault';
import { deleteAllCookies } from './utils';

// noRoktFunctional is noFunctional for Rokt only: mParticle's own storage,
// identity and events stay on, and the Rokt session ID the Rokt kit writes to
// its integration attributes is kept in page memory.

const apiKey = 'test_key';
const ROKT_MODULE_ID = 181;
const ROKT_SESSION_ID = 'rokt-session-1';
const OTHER_MODULE_ID = 128;

let testCount = 0;
let workspaceToken: string;
let storageName: string;
let instanceName: string;
let identityMethods: string[];
let failEventUploads: boolean;
let originalFetch: typeof global.fetch;

const mpidFor = { identify: 'mpid-1', login: 'mpid-2', logout: 'mpid-3' };

function flush(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await flush();
    }
}

function init(
    launcherOptions?: Record<string, boolean>
): IMParticleWebSDKInstance {
    mParticle.init(
        apiKey,
        {
            requestConfig: false,
            workspaceToken,
            flags: {
                offlineStorage: '100',
                eventBatchingIntervalMillis: '60000',
            },
            ...(launcherOptions ? { launcherOptions } : {}),
        } as any,
        instanceName
    );
    return (mParticle.getInstance(
        instanceName
    ) as unknown) as IMParticleWebSDKInstance;
}

function sdk() {
    return mParticle.getInstance(instanceName);
}

function consent(instance: IMParticleWebSDKInstance): CookieConsentManager {
    return instance._CookieConsentManager as CookieConsentManager;
}

function storedRecord(instance: IMParticleWebSDKInstance) {
    return instance._Persistence.getLocalStorage();
}

function setRoktSessionId(): void {
    sdk().setIntegrationAttribute(ROKT_MODULE_ID, {
        roktSessionId: ROKT_SESSION_ID,
    });
}

// Every value the SDK keeps on the device: localStorage, sessionStorage and
// cookies. mprtcl-v4 Base64-encodes some fields, integration attributes among
// them, so it is read decoded.
function deviceStorage(instance: IMParticleWebSDKInstance): string {
    const values: string[] = [
        document.cookie,
        JSON.stringify(storedRecord(instance)),
    ];
    [localStorage, sessionStorage].forEach(storage => {
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (key !== storageName) {
                values.push(storage.getItem(key) || '');
            }
        }
    });
    return values.join('\n');
}

function uploadedBatches(): any[] {
    return (global.fetch as jest.Mock).mock.calls
        .filter(([url]) => /\/events$/.test(url))
        .map(([, options]) => JSON.parse(options.body));
}

beforeEach(() => {
    testCount++;
    workspaceToken = `roktOnlyWS${testCount}`;
    storageName = `mprtcl-v4_${workspaceToken}`;
    instanceName = `rokt-only-${testCount}`;
    identityMethods = [];
    failEventUploads = false;
    localStorage.clear();
    sessionStorage.clear();
    deleteAllCookies();

    originalFetch = global.fetch;
    global.fetch = jest.fn(async (url: string) => {
        const match = /\/(identify|login|logout)(\?|$)/.exec(url);
        if (match) {
            identityMethods.push(match[1]);
            return {
                status: 200,
                headers: { get: (): null => null },
                json: async () => ({
                    mpid: mpidFor[match[1]],
                    context: null,
                    is_logged_in: match[1] === 'login',
                    matched_identities: {},
                }),
            };
        }
        if (/\/config\?/.test(url)) {
            return { status: 200, json: async () => ({}) };
        }
        if (failEventUploads && /\/events$/.test(url)) {
            return { status: 500 };
        }
        return { ok: true, status: 202 };
    }) as unknown as typeof global.fetch;
});

afterEach(() => {
    global.fetch = originalFetch;
    delete (window as any)[WIN_PAGE_PRIVACY_KEY];
});

describe('noRoktFunctional', () => {
    it('is read from launcherOptions at initialization and leaves mParticle storage and identity on', async () => {
        const instance = init({ noRoktFunctional: true });
        await settle();

        expect(consent(instance).getNoRoktFunctional()).toBe(true);
        expect(consent(instance).getNoFunctional()).toBe(false);
        // Automatic identify runs without an identifier, as it does with no flag.
        expect(identityMethods).toEqual(['identify']);
        expect(sdk().Identity.getCurrentUser().getMPID()).toBe(mpidFor.identify);
        const record = storedRecord(instance);
        expect(record.cu).toBe(mpidFor.identify);
        expect(record.gs.das).toBe(instance._Store.deviceId);
        expect(instance._Identity.idCache).toBeInstanceOf(LocalStorageVault);

        sdk().logEvent('stored event');
        expect(sessionStorage.getItem(`${storageName}-events`)).toContain(
            'stored event'
        );
    });

    it('keeps the Rokt session ID out of mprtcl-v4 and keeps it, and other integration attributes, in memory', async () => {
        const instance = init({ noRoktFunctional: true });
        await settle();

        sdk().setIntegrationAttribute(OTHER_MODULE_ID, { client_id: 'abc' });
        setRoktSessionId();

        expect(sdk().getIntegrationAttributes(ROKT_MODULE_ID)).toEqual({
            roktSessionId: ROKT_SESSION_ID,
        });
        expect(storedRecord(instance).gs.ia).toEqual({
            [OTHER_MODULE_ID]: { client_id: 'abc' },
        });
        expect(deviceStorage(instance)).not.toContain(ROKT_SESSION_ID);
    });

    it('keeps another attribute stored under the Rokt module', async () => {
        const instance = init({ noRoktFunctional: true });
        await settle();

        sdk().setIntegrationAttribute(ROKT_MODULE_ID, {
            roktSessionId: ROKT_SESSION_ID,
            other: 'kept',
        });

        expect(storedRecord(instance).gs.ia).toEqual({
            [ROKT_MODULE_ID]: { other: 'kept' },
        });
    });

    it("sends the Rokt session ID in this page's batches but keeps it out of stored events and retry batches", async () => {
        const instance = init({ noRoktFunctional: true });
        await settle();
        sdk().setIntegrationAttribute(OTHER_MODULE_ID, { client_id: 'abc' });
        setRoktSessionId();

        sdk().logEvent('rokt event');
        const storedEvents = sessionStorage.getItem(`${storageName}-events`);
        expect(storedEvents).toContain('rokt event');
        expect(storedEvents).toContain('client_id');
        expect(storedEvents).not.toContain(ROKT_SESSION_ID);

        failEventUploads = true;
        await instance._APIClient.uploader.prepareAndUpload(false, false);
        await settle();

        const [firstAttempt] = uploadedBatches();
        expect(
            firstAttempt.integration_attributes[ROKT_MODULE_ID]
        ).toEqual({ roktSessionId: ROKT_SESSION_ID });

        const retryBatches = localStorage.getItem(`${storageName}-batches`);
        expect(retryBatches).toContain(firstAttempt.source_request_id);
        expect(retryBatches).toContain('client_id');
        expect(retryBatches).not.toContain(ROKT_SESSION_ID);
        expect(deviceStorage(instance)).not.toContain(ROKT_SESSION_ID);

        // Queued events still carry it in memory.
        expect(sdk().getIntegrationAttributes(ROKT_MODULE_ID)).toEqual({
            roktSessionId: ROKT_SESSION_ID,
        });
    });

    it('does not read back a Rokt session ID stored on an earlier page, and keeps the rest of mprtcl-v4', async () => {
        // Page 1: no flags.
        const first = init();
        await settle();
        sdk().setIntegrationAttribute(OTHER_MODULE_ID, { client_id: 'abc' });
        setRoktSessionId();
        const deviceId = first._Store.deviceId;
        expect(storedRecord(first).gs.ia[ROKT_MODULE_ID]).toEqual({
            roktSessionId: ROKT_SESSION_ID,
        });

        // Page 2: noRoktFunctional at initialization.
        identityMethods = [];
        const second = init({ noRoktFunctional: true });
        await settle();

        expect(sdk().getIntegrationAttributes(ROKT_MODULE_ID)).toEqual({});
        expect(sdk().getIntegrationAttributes(OTHER_MODULE_ID)).toEqual({
            client_id: 'abc',
        });
        expect(sdk().Identity.getCurrentUser().getMPID()).toBe(mpidFor.identify);
        expect(second._Store.deviceId).toBe(deviceId);
        expect(storedRecord(second).gs.das).toBe(deviceId);
        expect(deviceStorage(second)).not.toContain(ROKT_SESSION_ID);
    });

    it('keeps the Rokt session ID in memory across a user switch without storing it', async () => {
        const instance = init({ noRoktFunctional: true });
        await settle();
        setRoktSessionId();

        sdk().Identity.login({ userIdentities: { customerid: 'customer' } });
        await settle();

        expect(sdk().Identity.getCurrentUser().getMPID()).toBe(mpidFor.login);
        expect(sdk().getIntegrationAttributes(ROKT_MODULE_ID)).toEqual({
            roktSessionId: ROKT_SESSION_ID,
        });
        expect(storedRecord(instance).cu).toBe(mpidFor.login);
        expect(deviceStorage(instance)).not.toContain(ROKT_SESSION_ID);

        sdk().Identity.logout({});
        await settle();
        expect(sdk().getIntegrationAttributes(ROKT_MODULE_ID)).toEqual({
            roktSessionId: ROKT_SESSION_ID,
        });
        expect(deviceStorage(instance)).not.toContain(ROKT_SESSION_ID);
    });

    it('from the page setter, keeps mprtcl-v4, drops the Rokt session ID from it on the next write, and stores it again once cleared', async () => {
        const instance = init();
        await settle();
        setRoktSessionId();
        // Without the flag it is stored, so the check below can see it.
        expect(deviceStorage(instance)).toContain(ROKT_SESSION_ID);

        instance._RoktManager.setPrivacyControl({ noRoktFunctional: true });
        expect(consent(instance).getNoFunctional()).toBe(false);
        // Nothing mParticle stored is removed.
        expect(storedRecord(instance).cu).toBe(mpidFor.identify);

        sdk().setIntegrationAttribute(OTHER_MODULE_ID, { client_id: 'abc' });
        expect(storedRecord(instance).gs.ia).toEqual({
            [OTHER_MODULE_ID]: { client_id: 'abc' },
        });
        expect(sdk().getIntegrationAttributes(ROKT_MODULE_ID)).toEqual({
            roktSessionId: ROKT_SESSION_ID,
        });

        instance._RoktManager.setPrivacyControl({ noRoktFunctional: false });
        sdk().setIntegrationAttribute(OTHER_MODULE_ID, { client_id: 'abc' });
        expect(storedRecord(instance).gs.ia[ROKT_MODULE_ID]).toEqual({
            roktSessionId: ROKT_SESSION_ID,
        });
    });

    it('never writes back a record read before the page setter turned it on', async () => {
        const instance = init();
        await settle();
        setRoktSessionId();
        // Store keeps a copy of the stored record, read before the change.
        instance._Store.syncPersistenceData();

        instance._RoktManager.setPrivacyControl({ noRoktFunctional: true });
        instance._Store.setLocalSessionAttribute('key', 'value');

        expect(deviceStorage(instance)).not.toContain(ROKT_SESSION_ID);
        expect(storedRecord(instance).gs.lsa).toEqual({ key: 'value' });
    });

    it('leaves storage exactly as noFunctional alone does when both flags are set', async () => {
        init();
        await settle();
        sdk().setIntegrationAttribute(OTHER_MODULE_ID, { client_id: 'abc' });
        setRoktSessionId();
        const page1 = localStorage.getItem(storageName);

        // A returning visitor's page 2, under each set of flags.
        const page2 = async (launcherOptions: Record<string, boolean>) => {
            localStorage.clear();
            sessionStorage.clear();
            localStorage.setItem(storageName, page1);
            identityMethods = [];
            const instance = init(launcherOptions);
            await settle();
            sdk().logEvent('page 2');
            return {
                noFunctional: consent(instance).getNoFunctional(),
                rokt: sdk().getIntegrationAttributes(ROKT_MODULE_ID),
                other: sdk().getIntegrationAttributes(OTHER_MODULE_ID),
                mpid: sdk().Identity.getCurrentUser().getMPID(),
                deviceId: instance._Store.deviceId,
                identityMethods,
                record: localStorage.getItem(storageName),
                events: sessionStorage.getItem(`${storageName}-events`),
                idCache: localStorage.getItem(`${storageName}-id-cache`),
            };
        };

        const noFunctional = await page2({ noFunctional: true });
        const both = await page2({ noFunctional: true, noRoktFunctional: true });

        expect(both).toEqual(noFunctional);
        // Today's noFunctional reads the stored record into memory unchanged.
        expect(both.rokt).toEqual({ roktSessionId: ROKT_SESSION_ID });
        expect(both.record).toBe(page1);
    });
});
