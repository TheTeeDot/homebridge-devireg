/** Errors raised by the SecureDeviceGrid client. */
export class SDGError extends Error {
    constructor(message) {
        super(message);
        this.name = new.target.name;
    }
}
/** The remote side sent something we did not expect. */
export class ProtocolError extends SDGError {
}
/** The grid refused to connect us to the requested peer. */
export class ConnectionRefused extends SDGError {
}
/** The grid could not reach the peer (offline, or too many connections). */
export class PeerTimeout extends SDGError {
}
/** The remote side closed the connection. */
export class ConnectionClosed extends SDGError {
}
/** Pairing challenge-response verification failed. */
export class PairingFailed extends SDGError {
}
/** The peer got our request but never answered. */
export class PeerSilent extends SDGError {
}
/** An operation took too long. */
export class TimeoutError extends SDGError {
}
//# sourceMappingURL=errors.js.map