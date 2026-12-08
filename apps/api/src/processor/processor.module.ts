import { Module } from '@nestjs/common';
import { FakeProcessorService } from './fake-processor.service';

@Module({ providers: [FakeProcessorService], exports: [FakeProcessorService] })
export class ProcessorModule {}
