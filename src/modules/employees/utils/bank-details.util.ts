import { maskAccountNumber } from '../../../common/utils/masking.util';
import { MaskedBankDetailsResponseDto } from '../dto/onboarding-details-response.dto';
import { SubmitBankDetailsDto } from '../dto/submit-bank-details.dto';
import { BankDetails } from '../schemas/employee.schema';

export interface NormalizedBankDetails {
  accountHolderName: string;
  accountNumber: string;
  ifscCode: string;
  bankName: string;
  branchName?: string;
}

/**
 * Normalizes validated bank details fields for persistence.
 */
export function normalizeBankDetailsInput(
  dto: SubmitBankDetailsDto,
): NormalizedBankDetails {
  return {
    accountHolderName: dto.accountHolderName.trim(),
    accountNumber: dto.accountNumber.trim(),
    ifscCode: dto.ifscCode.trim().toUpperCase(),
    bankName: dto.bankName.trim(),
    branchName: dto.branchName?.trim() || undefined,
  };
}

/**
 * Maps stored bank details into a masked response DTO so full account numbers
 * are not returned over API responses.
 */
export function toMaskedBankDetailsResponse(
  bankDetails?: BankDetails | null,
): MaskedBankDetailsResponseDto | null {
  if (!bankDetails) {
    return null;
  }

  return {
    accountHolderName: bankDetails.accountHolderName,
    bankName: bankDetails.bankName,
    ifscCode: bankDetails.ifscCode,
    branchName: bankDetails.branchName,
    accountNumber: maskAccountNumber(bankDetails.accountNumber),
  };
}
