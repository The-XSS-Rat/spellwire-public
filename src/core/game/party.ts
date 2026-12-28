// Parties: the numbers the server and the game agree on. Members never send each other text, only these.

/** A party member this close to the leader (in world tiles) is asked to join a fight the leader starts. */
export const PARTY_NEAR = 6;
/** How far from a pack's home a leader may stand when starting its fight: packs stroll up to 3 tiles, and you bump from the tile beside. */
export const SPAWN_REACH = 5;

/** How an invitation went, told to the member who sent it. */
export const INV = { declined: 0, accepted: 1, expired: 2, busy: 3, full: 4, gone: 5, notLeader: 6, wait: 7, sent: 8 } as const;
/** Why the server refused something a member asked for in a party fight. */
export const NO = { notLeader: 1, busy: 2, far: 3, noFight: 4, notTurn: 5, badAction: 6, refused: 7, wait: 8 } as const;
/** Why a fight that was being gathered did not start for a member. */
export const OFF = { late: 1, save: 2, leader: 3, broke: 4 } as const;
/** Who chose an action: the member, the server because their time ran out, or the caretaker standing in for them. */
export const BY = { member: 0, timeout: 1, caretaker: 2 } as const;

export const INV_TEXT: Record<number, string> = {
  [INV.declined]: 'declined your invitation.',
  [INV.accepted]: 'joined your party.',
  [INV.expired]: 'did not answer your invitation.',
  [INV.busy]: 'is already in a party, or is answering another invitation.',
  [INV.full]: 'cannot join: a party is at most 4 members.',
  [INV.gone]: 'is no longer online.',
  [INV.notLeader]: 'cannot be invited by you: only the party leader invites.',
  [INV.wait]: 'was asked a moment ago. Give it a little time.',
  [INV.sent]: 'has your invitation.',
};
export const NO_TEXT: Record<number, string> = {
  [NO.notLeader]: 'Only the party leader starts a party fight.',
  [NO.busy]: 'You are already in a party fight.',
  [NO.far]: 'That pack is too far away to start a party fight.',
  [NO.noFight]: 'That party fight is over.',
  [NO.notTurn]: 'It is not your turn.',
  [NO.badAction]: 'The server did not understand that move.',
  [NO.refused]: 'That move is not possible.',
  [NO.wait]: 'One moment: you asked for a party fight just now.',
};
export const OFF_TEXT: Record<number, string> = {
  [OFF.late]: 'The fight started without you.',
  [OFF.save]: 'Your game on the server could not be used for a party fight. Play on a moment so it saves, then try again.',
  [OFF.leader]: 'The party leader could not start the fight.',
  [OFF.broke]: 'The party fight could not be started.',
};
