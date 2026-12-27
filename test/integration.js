const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tests } = require('@iobroker/testing');

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

const dataFile = path.join(os.tmpdir(), `iobroker-smartmeter-test-${process.pid}.d0`);

async function writeData(time, energy) {
    // replace the file in one step, the adapter reads it continuously
    fs.writeFileSync(
        `${dataFile}.tmp`,
        `/ISk5MT174-0001\r\n0.9.1(${time})\r\n1.8.0(${energy}*kWh)\r\n9.4(088*C&082*C)\r\n0.0(00010213)\r\n!\r\n`,
    );
    for (let i = 0; ; i++) {
        try {
            fs.renameSync(`${dataFile}.tmp`, dataFile);
            return;
        } catch (err) {
            // Windows does not allow it while the adapter has the file open
            if (i >= 50 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
                throw err;
            }
            await wait(20);
        }
    }
}

async function waitForState(harness, id, value) {
    let state;
    for (let i = 0; i < 40; i++) {
        state = await harness.states.getStateAsync(id);
        if (state && state.val === value) {
            return state;
        }
        await wait(250);
    }
    assert.fail(`${id} is ${JSON.stringify(state && state.val)} and not ${JSON.stringify(value)}`);
}

tests.integration(path.join(__dirname, '..'), {
    allowedExitCodes: [11],

    defineAdditionalTests({ suite }) {
        suite('Read a D0 file', getHarness => {
            let harness;

            before(async function () {
                this.timeout(60000);
                harness = getHarness();
                await writeData('101743', '000123.456');
                await harness.changeAdapterConfig('smartmeter', {
                    native: {
                        protocol: 'D0Protocol',
                        transport: 'LocalFileTransport',
                        transportLocalFilePath: dataFile,
                        requestInterval: 0,
                        obisFallbackMedium: '',
                    },
                });
                await harness.startAdapterAndWait(true);
            });

            after(() => fs.rmSync(dataFile, { force: true }));

            it('creates the states without the fallback medium', async function () {
                this.timeout(20000);
                await waitForState(harness, 'smartmeter.0.1_8_0.value', 123.456);
                await waitForState(harness, 'smartmeter.0.1_8_0.rawvalue', '000123.456*kWh');
                await waitForState(harness, 'smartmeter.0.9_4.value2', 82);
                await waitForState(harness, 'smartmeter.0.info.connection', true);
                const obj = await harness.objects.getObjectAsync('smartmeter.0.1_8_0.value');
                assert.equal(obj.common.unit, 'kWh');
                assert.equal(obj.common.type, 'number');
            });

            it('reads continuously with interval 0 and keeps the type of a state', async function () {
                this.timeout(20000);
                await waitForState(harness, 'smartmeter.0.0_9_1.value', 101743);
                await writeData('001743', '000123.789');
                await waitForState(harness, 'smartmeter.0.1_8_0.value', 123.789);
                await waitForState(harness, 'smartmeter.0.0_9_1.value', 1743);
            });

            it('answers messages', async function () {
                this.timeout(20000);
                const send = command =>
                    new Promise(resolve => harness.sendTo('smartmeter.0', command, null, resp => resolve(resp)));
                const ports = await send('listUartOptions');
                assert.equal(ports.at(-1).value, '-');
                assert.deepEqual(await send('doesNotExist'), { error: 'Unknown command doesNotExist' });
            });
        });
    },
});
