/** Error con el código HTTP que la ruta tiene que devolver. */
export class ChannelError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
