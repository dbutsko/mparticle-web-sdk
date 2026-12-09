import { IMParticleWebSDKInstance } from './mp-instance';
import { IntegrationAttributes } from './store';
import { hasOwnProp, isObject } from './utils';

// The Rokt kit keeps the Rokt session ID in its integration attributes.
const ROKT_MODULE_ID = 181;
const ROKT_SESSION_ID = 'roktSessionId';

/**
 * True while noRoktFunctional keeps the Rokt session ID in page memory: the
 * current page's event batches still carry it, but no copy the SDK stores on
 * the device does, and a stored one is not read back. Under noFunctional,
 * storage behaves exactly as it does without noRoktFunctional.
 */
export function isRoktSessionIdMemoryOnly(
    mpInstance: IMParticleWebSDKInstance
): boolean {
    const manager = mpInstance._CookieConsentManager;
    return (
        !!manager &&
        manager.getNoRoktFunctional() &&
        !manager.getNoFunctional()
    );
}

function hasRoktSessionId(
    integrationAttributes: IntegrationAttributes
): boolean {
    const rokt = isObject(integrationAttributes)
        ? integrationAttributes[ROKT_MODULE_ID]
        : undefined;
    return !!rokt && isObject(rokt) && hasOwnProp(rokt, ROKT_SESSION_ID);
}

/**
 * A copy without the Rokt session ID, keeping every other integration
 * attribute. Returns the same object when there is nothing to remove.
 */
export function withoutRoktSessionId(
    integrationAttributes: IntegrationAttributes
): IntegrationAttributes {
    if (!hasRoktSessionId(integrationAttributes)) {
        return integrationAttributes;
    }
    const remaining = { ...integrationAttributes[ROKT_MODULE_ID] };
    delete remaining[ROKT_SESSION_ID];
    const copy = { ...integrationAttributes };
    if (Object.keys(remaining).length) {
        copy[ROKT_MODULE_ID] = remaining;
    } else {
        delete copy[ROKT_MODULE_ID];
    }
    return copy;
}

/**
 * The integration attributes to hold after reading storage: what storage
 * holds, without a Rokt session ID stored earlier, plus the one this page
 * already holds in memory, so reading storage again after an identity call
 * keeps it.
 */
export function withMemoryRoktSessionId(
    stored: IntegrationAttributes,
    memory: IntegrationAttributes
): IntegrationAttributes {
    const restored = withoutRoktSessionId(stored);
    if (!hasRoktSessionId(memory)) {
        return restored;
    }
    const rokt = { ...(restored[ROKT_MODULE_ID] || {}) };
    rokt[ROKT_SESSION_ID] = memory[ROKT_MODULE_ID][ROKT_SESSION_ID];
    const copy = { ...restored };
    copy[ROKT_MODULE_ID] = rokt;
    return copy;
}

/**
 * Copies for storage of items whose integration attributes, under `field`,
 * hold the Rokt session ID, without it. Other items are returned as they are.
 */
export function withoutStoredRoktSessionIds<T extends object>(
    mpInstance: IMParticleWebSDKInstance,
    items: T[],
    field: string
): T[] {
    if (!isRoktSessionIdMemoryOnly(mpInstance)) {
        return items;
    }
    return items.map(item => {
        const integrationAttributes = (item as Record<string, unknown>)[
            field
        ] as IntegrationAttributes;
        const stored = withoutRoktSessionId(integrationAttributes);
        if (stored === integrationAttributes) {
            return item;
        }
        const copy = { ...item } as Record<string, unknown>;
        copy[field] = stored;
        return copy as T;
    });
}
