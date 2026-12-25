export type ServiceKind = 'host' | 'peer' | 'external-api';
export type ServiceOwner = 'self' | 'peer' | 'third-party';
export type ServiceStatus = 'reachable' | 'unreachable' | 'unchecked';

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
}