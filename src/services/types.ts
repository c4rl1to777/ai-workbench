export type ServiceKind =
  | 'host'
  | 'peer'
  | 'external-api'
  | 'provisioner'
  | 'provisioned-host';
export type ServiceOwner = 'self' | 'peer' | 'third-party';
export type ServiceStatus = 'reachable' | 'unreachable' | 'unchecked';

export interface ProvisionedBy {
  provisionerId: string;
  instanceId: string;
  provisionedAt: number;
}

export interface CostEstimate {
  usdPerHour?: number;
  size?: string;
  image?: string;
}

export interface Service {
  id: string;
  name: string;
  description: string;
  kind: ServiceKind;
  baseUrl: string;
  owner: ServiceOwner;
  capabilities: string[];
  protocolVersion?: string;
  addedAt: number;
  lastSeenAt?: number;
  status: ServiceStatus;
  tokenRef: string;
  provisionedBy?: ProvisionedBy;
  costEstimate?: CostEstimate;
}