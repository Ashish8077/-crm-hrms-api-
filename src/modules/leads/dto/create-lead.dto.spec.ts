import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { LeadSource } from '../constants/lead-source.constant';
import { LeadStatus } from '../constants/lead-status.constant';
import { CreateLeadDto } from './create-lead.dto';
import { ListLeadsQueryDto } from './list-leads-query.dto';
import { UpdateLeadDto } from './update-lead.dto';
import { LeadMapper } from '../mappers/lead.mapper';

describe('CreateLeadDto, UpdateLeadDto & ListLeadsQueryDto Validation', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  const createMeta: ArgumentMetadata = {
    type: 'body',
    metatype: CreateLeadDto,
  };

  const updateMeta: ArgumentMetadata = {
    type: 'body',
    metatype: UpdateLeadDto,
  };

  const queryMeta: ArgumentMetadata = {
    type: 'query',
    metatype: ListLeadsQueryDto,
  };

  it('should accept a completely empty payload because all Create Lead fields are optional', async () => {
    const transformed = (await pipe.transform({}, createMeta)) as CreateLeadDto;
    expect(transformed).toBeInstanceOf(CreateLeadDto);

    const createData = LeadMapper.toCreateData(transformed);
    expect(createData.firstName).toBeNull();
    expect(createData.lastName).toBeNull();
    expect(createData.email).toBeNull();
    expect(createData.phone).toBeNull();
    expect(createData.websiteUrl).toBeNull();
    expect(createData.linkedinUrl).toBeNull();
    expect(createData.source).toBe(LeadSource.OTHER);
    expect(createData.status).toBe(LeadStatus.NEW);
  });

  it('should normalize empty and whitespace strings to null/undefined without failing email, phone, or url validators', async () => {
    const transformed = (await pipe.transform(
      {
        firstName: '',
        lastName: '   ',
        email: '',
        phone: '  ',
        alternatePhone: '',
        companyName: '',
        jobTitle: '',
        industry: '',
        source: '',
        status: '',
        priority: '',
        score: '',
        estimatedValue: '',
        websiteUrl: '',
        linkedinUrl: '   ',
        nextFollowUpDate: '',
        ownerId: '',
        description: '',
      },
      createMeta,
    )) as CreateLeadDto;

    expect(transformed.firstName).toBeNull();
    expect(transformed.lastName).toBeNull();
    expect(transformed.email).toBeNull();
    expect(transformed.phone).toBeNull();
    expect(transformed.alternatePhone).toBeNull();
    expect(transformed.companyName).toBeNull();
    expect(transformed.jobTitle).toBeNull();
    expect(transformed.websiteUrl).toBeNull();
    expect(transformed.linkedinUrl).toBeNull();
    expect(transformed.industry).toBeNull();
    expect(transformed.source).toBeUndefined();
    expect(transformed.status).toBeUndefined();
    expect(transformed.priority).toBeUndefined();
    expect(transformed.score).toBeUndefined();
    expect(transformed.estimatedValue).toBeNull();
    expect(transformed.nextFollowUpDate).toBeNull();
    expect(transformed.ownerId).toBeUndefined();
  });

  it('should accept LeadSource.NAUKRI in CreateLeadDto and ListLeadsQueryDto', async () => {
    const created = (await pipe.transform(
      {
        source: LeadSource.NAUKRI,
        websiteUrl: 'https://example.com/profile',
        linkedinUrl: 'https://www.linkedin.com/in/jane-doe',
      },
      createMeta,
    )) as CreateLeadDto;

    expect(created.source).toBe(LeadSource.NAUKRI);
    expect(created.websiteUrl).toBe('https://example.com/profile');
    expect(created.linkedinUrl).toBe('https://www.linkedin.com/in/jane-doe');

    const query = (await pipe.transform(
      { source: LeadSource.NAUKRI },
      queryMeta,
    )) as ListLeadsQueryDto;
    expect(query.source).toBe(LeadSource.NAUKRI);
  });

  it('should reject invalid non-empty email, websiteUrl, or linkedinUrl values', async () => {
    await expect(
      pipe.transform({ email: 'not-an-email' }, createMeta),
    ).rejects.toThrow();

    await expect(
      pipe.transform({ websiteUrl: 'not-a-valid-url' }, createMeta),
    ).rejects.toThrow();

    await expect(
      pipe.transform({ websiteUrl: 'javascript:alert(1)' }, createMeta),
    ).rejects.toThrow();

    await expect(
      pipe.transform({ linkedinUrl: 'ftp://linkedin.com/in/test' }, createMeta),
    ).rejects.toThrow();
  });

  it('should allow UpdateLeadDto to clear nullable text and URL fields back to null', async () => {
    const updated = (await pipe.transform(
      {
        email: '',
        phone: '',
        websiteUrl: '',
        linkedinUrl: '',
      },
      updateMeta,
    )) as UpdateLeadDto;

    const patch = LeadMapper.toUpdateData(updated);
    expect(patch.email).toBeNull();
    expect(patch.phone).toBeNull();
    expect(patch.websiteUrl).toBeNull();
    expect(patch.linkedinUrl).toBeNull();
  });
});
