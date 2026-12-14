// Generated from ops.openapi.json. Do not edit.
export interface paths {
    "/ops/api/ticket": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getOpsTicket"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/ops/api/batches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["startOpsInventory"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/ops/api/results": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getOpsResults"];
        put?: never;
        post: operations["maintainOpsResults"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/batches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @deprecated */
        post: operations["startOpsInventoryLegacy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/result-maintenance": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @deprecated */
        get: operations["getOpsResultsLegacy"];
        put?: never;
        /** @deprecated */
        post: operations["maintainOpsResultsLegacy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        Inventory: {
            /** @constant */
            action: "inventory";
            /** @constant */
            confirmation: "全量盘点";
        };
        Maintenance: {
            /** @constant */
            action: "delete";
            batchId: string;
            confirmation: string;
        } | {
            /** @constant */
            action: "compact";
            /** @constant */
            confirmation: "回收空间";
        };
        Ticket: {
            /** @constant */
            ok: true;
            ticket: string;
        };
        Started: {
            batchId: string;
            /** @constant */
            status: "running";
            recoveryId: string;
        };
        Operation: {
            /** @enum {unknown} */
            action: "compact" | "delete" | "inventory";
            /** @enum {unknown} */
            status: "running" | "succeeded" | "failed";
            startedAt: string;
            batchId?: string;
            recoveryId?: string;
            result?: Record<string, never>;
            error?: string;
        };
        Accepted: {
            /** @constant */
            ok: true;
            operation: components["schemas"]["Operation"];
        };
        Listing: {
            /** @constant */
            ok: true;
            operation?: components["schemas"]["Operation"] | null;
            batches?: Record<string, never>[];
            database?: Record<string, never>;
            batch?: Record<string, never>;
            files?: Record<string, never>;
            rows?: Record<string, never>;
            savedMaterialReviews?: number;
        };
        Error: {
            /** @constant */
            ok: false;
            error: string;
            code?: string;
        };
    };
    responses: {
        /** @description Request rejected. No fallback to business access. */
        Rejected: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/json": components["schemas"]["Error"];
            };
        };
    };
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    getOpsTicket: {
        parameters: {
            query: {
                action: "delete" | "compact" | "inventory";
                /** @description Required only for delete */
                batch?: string;
            };
            header: {
                "X-Requested-With": "order-reconciliation";
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Ticket"];
                };
            };
            400: components["responses"]["Rejected"];
            403: components["responses"]["Rejected"];
            409: components["responses"]["Rejected"];
            412: components["responses"]["Rejected"];
            503: components["responses"]["Rejected"];
        };
    };
    startOpsInventory: {
        parameters: {
            query?: never;
            header: {
                "X-Requested-With": "order-reconciliation";
                "X-Ops-Ticket": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Inventory"];
            };
        };
        responses: {
            /** @description Success */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Started"];
                };
            };
            400: components["responses"]["Rejected"];
            403: components["responses"]["Rejected"];
            409: components["responses"]["Rejected"];
            412: components["responses"]["Rejected"];
            503: components["responses"]["Rejected"];
        };
    };
    getOpsResults: {
        parameters: {
            query?: {
                batch?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Listing"];
                };
            };
            400: components["responses"]["Rejected"];
            403: components["responses"]["Rejected"];
            404: components["responses"]["Rejected"];
            409: components["responses"]["Rejected"];
            412: components["responses"]["Rejected"];
            503: components["responses"]["Rejected"];
        };
    };
    maintainOpsResults: {
        parameters: {
            query?: never;
            header: {
                "X-Requested-With": "order-reconciliation";
                "X-Ops-Ticket": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Maintenance"];
            };
        };
        responses: {
            /** @description Success */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Accepted"];
                };
            };
            400: components["responses"]["Rejected"];
            403: components["responses"]["Rejected"];
            409: components["responses"]["Rejected"];
            412: components["responses"]["Rejected"];
            503: components["responses"]["Rejected"];
        };
    };
    startOpsInventoryLegacy: {
        parameters: {
            query?: never;
            header: {
                "X-Requested-With": "order-reconciliation";
                "X-Ops-Ticket": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Inventory"];
            };
        };
        responses: {
            /** @description Success */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Started"];
                };
            };
            400: components["responses"]["Rejected"];
            403: components["responses"]["Rejected"];
            409: components["responses"]["Rejected"];
            412: components["responses"]["Rejected"];
            503: components["responses"]["Rejected"];
        };
    };
    getOpsResultsLegacy: {
        parameters: {
            query?: {
                batch?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Listing"];
                };
            };
            400: components["responses"]["Rejected"];
            403: components["responses"]["Rejected"];
            404: components["responses"]["Rejected"];
            409: components["responses"]["Rejected"];
            412: components["responses"]["Rejected"];
            503: components["responses"]["Rejected"];
        };
    };
    maintainOpsResultsLegacy: {
        parameters: {
            query?: never;
            header: {
                "X-Requested-With": "order-reconciliation";
                "X-Ops-Ticket": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Maintenance"];
            };
        };
        responses: {
            /** @description Success */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Accepted"];
                };
            };
            400: components["responses"]["Rejected"];
            403: components["responses"]["Rejected"];
            409: components["responses"]["Rejected"];
            412: components["responses"]["Rejected"];
            503: components["responses"]["Rejected"];
        };
    };
}

export declare function validCommand(input: unknown): input is components['schemas']['Inventory'] | components['schemas']['Maintenance'];
