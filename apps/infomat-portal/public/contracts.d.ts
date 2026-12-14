// Generated from portal.openapi.json. Do not edit.
export interface paths {
    "/api/catalog": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getCatalog"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head: operations["headCatalog"];
        patch?: never;
        trace?: never;
    };
    "/api/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getHealth"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head: operations["headHealth"];
        patch?: never;
        trace?: never;
    };
    "/api/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getStatus"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head: operations["headStatus"];
        patch?: never;
        trace?: never;
    };
    "/api/services": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getServices"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head: operations["headServices"];
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        Action: {
            label: string;
            route: string;
            keywords: string[];
        };
        Tier: {
            id: string;
            label: string;
            order: number;
            visible_roles: string[];
            collapse_by_default: boolean;
            default_visible: boolean;
        };
        Theme: {
            id: string;
            label: string;
            description: string;
        };
        Entry: {
            id: string;
            name: string;
            port: number;
            category: string;
            path: string;
            /** @enum {unknown} */
            access: "host" | "portal" | "loopback" | "fixed";
            icon: string;
            color: string;
            note?: string;
            host?: string;
            legacy_id: string;
            base_url: string;
            summary: string;
            tier: string;
            boundary: {
                owns: string[];
                not_owns: string[];
            };
            actions: components["schemas"]["Action"][];
            theme_group?: string;
            ops_isolation?: {
                restricted_features: string[];
                required_role: string;
            };
            snapshot_meta?: {
                captured_at: string;
                object_count: number;
                field_count: number;
                is_static: boolean;
            };
        };
        Catalog: {
            /** @constant */
            schema_version: "2.0.0";
            updated_at: string;
            tiers: components["schemas"]["Tier"][];
            themes: components["schemas"]["Theme"][];
            entries: components["schemas"]["Entry"][];
        };
        Service: {
            id: string;
            name: string;
            port: number;
            category: string;
            path: string;
            /** @enum {unknown} */
            access: "host" | "portal" | "loopback" | "fixed";
            icon: string;
            color: string;
            note?: string;
            host?: string;
            label: string;
            description: string;
            tags: string[];
        };
        Services: {
            services: components["schemas"]["Service"][];
        };
        Health: {
            /** @constant */
            status: "ok";
            /** @constant */
            service: "infomat-portal";
            version: string;
        };
        Status: {
            checkedAt?: string;
            /** @constant */
            scope: "webpage";
            services: {
                id: string;
                /** @enum {unknown} */
                state: "reachable" | "unreachable" | "unexpected";
                httpStatus?: number;
                durationMs?: number;
            }[];
        };
        Failure: {
            error: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: {
        /** @description SHA-256 of the complete active catalog. */
        CatalogDigest: string;
        /** @description Identifiers of visible tiers in display order. */
        VisibleTiers: string;
        /** @description Correlation identifier for this request. */
        RequestId: string;
    };
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    getCatalog: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Catalog */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    "X-Portal-View": components["headers"]["VisibleTiers"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Catalog"];
                };
            };
            /** @description Failure */
            401: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Failure"];
                };
            };
            /** @description Failure */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Failure"];
                };
            };
        };
    };
    headCatalog: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Headers only */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    "X-Portal-View": components["headers"]["VisibleTiers"];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Invalid identity */
            401: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Unavailable */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    getHealth: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Health */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Health"];
                };
            };
            /** @description Failure */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Failure"];
                };
            };
        };
    };
    headHealth: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Headers only */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Unavailable */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    getStatus: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Status */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    "X-Portal-View": components["headers"]["VisibleTiers"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Status"];
                };
            };
            /** @description Failure */
            401: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Failure"];
                };
            };
            /** @description Failure */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Failure"];
                };
            };
        };
    };
    headStatus: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Headers only */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    "X-Portal-View": components["headers"]["VisibleTiers"];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Invalid identity */
            401: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Unavailable */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    getServices: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Services */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Services"];
                };
            };
            /** @description Failure */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Failure"];
                };
            };
        };
    };
    headServices: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Headers only */
            200: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    "X-Portal-Catalog": components["headers"]["CatalogDigest"];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Unavailable */
            503: {
                headers: {
                    "X-Request-Id": components["headers"]["RequestId"];
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
}

export declare function validateCatalog(payload: unknown): payload is components['schemas']['Catalog'];
export declare function validateHealth(payload: unknown): payload is components['schemas']['Health'];
export declare function validateStatus(payload: unknown): payload is components['schemas']['Status'];
export declare function validateServices(payload: unknown): payload is components['schemas']['Services'];
export declare const validators: { [K in keyof paths]: (payload:unknown)=>payload is paths[K]["get"]["responses"][200]["content"]["application/json"] };
