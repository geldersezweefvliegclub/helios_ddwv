import { HttpModule } from './http/http.router';
import { BezwaarModule } from './bezwaar/bezwaar.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import * as Joi from 'joi';
import { HeliosModule } from './helios/helios.module';
import { MqttModule } from './mqtt/mqtt.module';
import { GoogleModule } from './google/google.module';
import { CronModule } from './cron/cron.module';
import { DdwvBeslissingModule } from './ddwv_beslissing/ddwv-beslissing.module';
import { FacturenModule } from './facturen/facturen.module';
import { TransactiesModule } from './transacties/transacties.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        HELIOS_URL: Joi.string().uri().required(),
        HELIOS_USERNAME: Joi.string().required(),
        HELIOS_SLEUTEL_PATH: Joi.string().required(),
        GOOGLE_CREDENTIALS_PATH: Joi.string().required(),
        GOOGLE_ADMIN_EMAIL: Joi.string().email().required(),
        NODE_ENV: Joi.string().optional().allow(''),   // alleen production of productie verstuurt e-mail
        MAIL_LOG_DIR: Joi.string().optional().allow(''),   // niet verstuurde mails als HTML, standaard ./mail-log/
        CRON_DDWV_BESLISSING: Joi.string().optional(),
        CRON_TRANSACTIES: Joi.string().optional(),
        CRON_FACTUREN: Joi.string().optional(),
        FACTUREN_VANAF: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).optional(),
        CRON_TIMEZONE: Joi.string().optional(),
        DDWV_EMAIL: Joi.string().email().optional(),
        BEZWAAR_URL: Joi.string().uri().required(),
        GOOGLE_DOMAIN: Joi.string().optional(),
        CRON_AFLEVERING: Joi.string().optional(),
        DDWV_ERROR_EMAIL: Joi.string().email().optional(),
        MQTT_BROKER_URL: Joi.string().allow('').optional(),
        MQTT_USERNAME: Joi.string().allow('').optional(),
        MQTT_PASSWORD: Joi.string().allow('').optional(),
        PORT: Joi.number().integer().min(0).allow('').optional()
      })
    }),
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    HttpModule,                  // routes op PORT naast GET /Health (zoals /bezwaar)
    CronModule,                  // cron jobs met de hand starten: cron run <naam>
    MqttModule,                  // heartbeat op MQTT en GET /Health
    HeliosModule,
    GoogleModule,
    DdwvBeslissingModule,
    TransactiesModule,
    FacturenModule,
    BezwaarModule
  ]
})
export class AppModule {}
