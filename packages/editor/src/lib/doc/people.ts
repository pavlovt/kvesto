/** Someone a response can be sent to for approval: a workspace member, as `GET /workspaces/{id}/members` lists them. */
export interface ApproverCandidate {
  id: string;
  email?: string | null;
  name?: string | null;
}
