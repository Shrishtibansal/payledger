import { ArgumentMetadata } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsString, ValidateNested } from 'class-validator';
import { ApiError } from './errors/api-error';
import { createValidationPipe } from './validation';

class Card {
  @IsString() number!: string;
}
class Body {
  @IsInt() amount!: number;
  @ValidateNested() @Type(() => Card) card!: Card;
}
const meta: ArgumentMetadata = { type: 'body', metatype: Body };

async function errorFor(value: unknown): Promise<ApiError> {
  try {
    await createValidationPipe().transform(value, meta);
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected a validation error');
}

describe('validation pipe', () => {
  it('rejects unknown fields by name', async () => {
    const e = await errorFor({ amount: 1, card: { number: '1' }, ammount: 5 });
    expect(e).toMatchObject({ status: 400, code: 'parameter_invalid', param: 'ammount' });
    expect(e.message).toBe('Received unknown parameter: ammount');
  });

  it('reports nested fields with a dotted path', async () => {
    const e = await errorFor({ amount: 1, card: { number: 42 } });
    expect(e.param).toBe('card.number');
  });

  it('does not convert "100" into a number', async () => {
    const e = await errorFor({ amount: '100', card: { number: '1' } });
    expect(e).toMatchObject({ param: 'amount' });
  });

  it('says a missing field is missing', async () => {
    const e = await errorFor({ card: { number: '1' } });
    expect(e).toMatchObject({ code: 'parameter_missing', param: 'amount' });
  });
});
